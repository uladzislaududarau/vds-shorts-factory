"""Cinematic Motion Captions: settings, overlay tasks, procedural sound effects and face tracks.

The 3D frames are drawn by the browser engine (frontend/src/motion), the very code that runs the live
preview, so the export matches the preview frame for frame. A montage render publishes an *overlay task*
(words on the output timeline, size, fps, style, faces); the open app window claims it, renders frame
n at t = n / fps and streams raw RGBA here. FFmpeg stores the layer as transparent QuickTime Animation
(qtrle), cached by the task key, and the montage render composites it over the picture.

Sound effects are synthesised here with numpy (no samples, no licences) and served to the preview, so
the browser and the MP4 play the same files at the same moments and gains.
"""
import hashlib
import json
import math
import subprocess
import threading
import time
import wave
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import Field

from . import db
from .config import DATA, FFMPEG, FFPROBE, safe_path
from .media import check_job, ISOLATED
from .schemas import StrictModel, VideoAspect, VIDEO_SIZES

ENGINE = 'motion-2'
ROOT_DIR = DATA / 'motion'
SFX_DIR = ROOT_DIR / 'sfx'
CACHE_DIR = ROOT_DIR / 'cache'
FACES_DIR = ROOT_DIR / 'faces'
for folder in (SFX_DIR, CACHE_DIR, FACES_DIR):
    folder.mkdir(parents=True, exist_ok=True)

HEX = r'^#[0-9A-Fa-f]{6}$'
STYLES = ('smart', 'rise', 'cascade', 'focus', 'marker', 'flap', 'decode',
          'monumental', 'chrome', 'brutal', 'tunnel', 'shatter', 'editorial', 'inflate', 'velocity', 'stack', 'holo')
FONTS = ('auto', 'unbounded', 'russo', 'oswald', 'golos', 'manrope', 'montserrat', 'playfair')
SFX_KINDS = ('whoosh', 'bass', 'slam', 'pop', 'glitch', 'swish', 'shatter', 'riser', 'tick')
RATE = 48000
# A window that claimed a task must keep sending frames; otherwise another window may take it over.
LEASE_SECONDS = 90
CLAIM_TIMEOUT = 20 * 60


class MotionSfx(StrictModel):
    enabled: bool = True
    volume: float = Field(default=.7, ge=0, le=1)
    accents_only: bool = False


class MotionSettings(StrictModel):
    style: Literal['smart', 'rise', 'cascade', 'focus', 'marker', 'flap', 'decode', 'monumental', 'chrome', 'brutal', 'tunnel',
                   'shatter', 'editorial', 'inflate', 'velocity', 'stack', 'holo'] = 'smart'
    intensity: float = Field(default=.7, ge=0, le=1)
    depth: float = Field(default=.6, ge=0, le=1)
    font: Literal['auto', 'unbounded', 'russo', 'oswald', 'golos', 'manrope', 'montserrat', 'playfair'] = 'auto'
    # None = the style's own palette.
    color: str | None = Field(default=None, pattern=HEX)
    accent: str | None = Field(default=None, pattern=HEX)
    position: Literal['auto', 'top', 'center', 'bottom'] = 'auto'
    size_scale: float = Field(default=1, ge=.5, le=1.5)
    vertical_offset: float = Field(default=0, ge=-.4, le=.4)
    safe_zones: bool = True
    avoid_faces: bool = True
    motion_blur: bool = True
    sfx: MotionSfx = Field(default_factory=MotionSfx)


class SfxEvent(StrictModel):
    kind: Literal['whoosh', 'bass', 'slam', 'pop', 'glitch', 'swish', 'shatter', 'riser', 'tick']
    t: float = Field(ge=0, le=3600)
    gain: float = Field(ge=0, le=1.5)


class FinishBody(StrictModel):
    frames: int = Field(ge=1)
    events: list[SfxEvent] = Field(default_factory=list, max_length=4000)


class FailBody(StrictModel):
    error: str = Field(default='', max_length=400)


class FaceClip(StrictModel):
    media_kind: Literal['upload', 'source', 'render']
    media_id: str = Field(pattern=r'^[0-9a-f]{32}$')
    start: float = Field(ge=0)
    end: float = Field(gt=0)


class FaceRequest(StrictModel):
    format: VideoAspect = '9:16'
    fit: Literal['blur', 'fill', 'fit'] = 'blur'
    clips: list[FaceClip] = Field(default_factory=list, max_length=40)


# ---------------------------------------------------------------- procedural sound effects
#
# Every sound is a pure function of a fixed seed: the files are identical on every machine.
# `anchor` is the moment inside the file that lands on the animation beat (a riser ends on it).

def _svf_bandpass(x, centre, q):
    """Chamberlin state-variable band-pass with a per-sample centre frequency (Hz)."""
    import numpy as np
    out = np.empty_like(x)
    low = band = 0.0
    damp = 1.0 / max(.5, q)
    f = 2 * np.sin(np.pi * np.clip(centre, 20, RATE / 6) / RATE)
    for i in range(len(x)):
        high = x[i] - low - damp * band
        band += f[i] * high
        low += f[i] * band
        out[i] = band
    return out


def _onepole(x, cutoff, high=False):
    import numpy as np
    a = math.exp(-2 * math.pi * cutoff / RATE)
    out = np.empty_like(x)
    y = 0.0
    for i in range(len(x)):
        y = (1 - a) * x[i] + a * y
        out[i] = y
    return x - out if high else out


def _reverb(x, seconds, level, rng, tone=6000):
    """Short room: convolution with exponentially decaying stereo noise, darkened above `tone` Hz."""
    import numpy as np
    n = int(seconds * RATE)
    t = np.arange(n) / RATE
    ir = rng.standard_normal((2, n)) * np.exp(-t * 6.5 / seconds)
    ir[:, :int(.008 * RATE)] = 0
    spectrum = np.fft.rfft(ir)
    freqs = np.fft.rfftfreq(n, 1 / RATE)
    ir = np.fft.irfft(spectrum / (1 + (freqs / tone) ** 2), n)
    ir /= np.sqrt((ir ** 2).sum(axis=1, keepdims=True))
    size = x.shape[1] + n
    fft = 1 << (size - 1).bit_length()
    wet = np.fft.irfft(np.fft.rfft(x, fft) * np.fft.rfft(ir, fft), fft)[:, :size]
    dry = np.zeros((2, size))
    dry[:, :x.shape[1]] = x
    return dry + wet * level


def _pan(mono, left, right):
    import numpy as np
    return np.vstack([mono * left, mono * right])


def _synth(kind):
    import numpy as np
    rng = np.random.default_rng(SFX_KINDS.index(kind) * 7919 + 17)
    if kind in ('whoosh', 'swish'):
        length, peak = (.8, .5) if kind == 'whoosh' else (.36, .2)
        n = int(length * RATE)
        t = np.arange(n) / RATE
        u = t / length
        rise = np.clip(t / peak, 0, 1)
        env = np.where(t < peak, rise ** 2.2, np.exp(-(t - peak) * (7 if kind == 'whoosh' else 16)))
        lo, hi = (260, 2600) if kind == 'whoosh' else (1400, 7200)
        centre = lo + (hi - lo) * np.sin(np.pi * np.clip(u / (peak / length) * .5, 0, 1)) ** 2
        centre = np.where(t < peak, centre, hi * np.exp(-(t - peak) * 3) + lo * .6)
        noise = rng.standard_normal(n)
        body = _svf_bandpass(noise, centre, 1.4 if kind == 'whoosh' else 2.2) * env
        air = _onepole(rng.standard_normal(n), 5000, high=True) * env * .18
        mono = body + air
        side = np.clip(u * 1.4, 0, 1)
        stereo = np.vstack([mono * (1 - .55 * side), mono * (.45 + .55 * side)])
        return _reverb(stereo, .5, .12, rng, tone=5000), peak
    if kind == 'bass':
        n = int(1.5 * RATE)
        t = np.arange(n) / RATE
        freq = 36 + 74 * np.exp(-t * 16)
        phase = 2 * np.pi * np.cumsum(freq) / RATE
        env = np.minimum(1, t / .003) * np.exp(-t * 2.6)
        body = np.tanh(np.sin(phase) * 2.2) * env
        click = _onepole(rng.standard_normal(n), 1800, high=True) * np.exp(-t * 260) * .5
        rumble = _onepole(rng.standard_normal(n), 120) * np.exp(-t * 4) * 1.8
        mono = body + click + rumble
        return _reverb(_pan(mono, 1, 1), .9, .1, rng, tone=700), 0.0
    if kind == 'slam':
        n = int(1.0 * RATE)
        t = np.arange(n) / RATE
        freq = 48 + 110 * np.exp(-t * 30)
        kick = np.sin(2 * np.pi * np.cumsum(freq) / RATE) * np.minimum(1, t / .002) * np.exp(-t * 7)
        crack = _svf_bandpass(rng.standard_normal(n), np.full(n, 2300.0), 1.1) * np.exp(-t * 22) * 1.6
        metal = sum(np.sin(2 * np.pi * f * t + p) * a for f, p, a in ((437, .3, .3), (1021, 1.1, .22), (1653, 2.0, .16), (2511, .7, .1))) * np.exp(-t * 9)
        mono = np.tanh((kick * 1.4 + crack + metal * .5) * 1.3)
        return _reverb(_pan(mono, 1, .96), .7, .2, rng, tone=3500), 0.0
    if kind == 'pop':
        n = int(.22 * RATE)
        t = np.arange(n) / RATE
        freq = 1150 - 820 * np.exp(-t * 70)
        tone = np.sin(2 * np.pi * np.cumsum(freq) / RATE) * np.minimum(1, t / .0015) * np.exp(-t * 34)
        tick = _onepole(rng.standard_normal(n), 3000, high=True) * np.exp(-t * 900) * .35
        return _reverb(_pan(tone + tick, 1, 1), .25, .08, rng, tone=4000), .004
    if kind == 'glitch':
        n = int(.5 * RATE)
        mono = np.zeros(n)
        cursor = 0
        while cursor < n - 400:
            size = int(rng.uniform(.012, .055) * RATE)
            end = min(n, cursor + size)
            seg = np.arange(end - cursor) / RATE
            freq = rng.choice([90, 140, 220, 440, 880, 1760, 3100])
            square = np.sign(np.sin(2 * np.pi * freq * seg))
            hold = max(1, int(rng.uniform(4, 40)))
            crushed = np.repeat(rng.uniform(-1, 1, (end - cursor) // hold + 1), hold)[:end - cursor]
            mono[cursor:end] = (square * .6 + crushed * .5) * rng.uniform(.4, 1)
            cursor = end + int(rng.uniform(0, .02) * RATE)
        t = np.arange(n) / RATE
        mono *= np.exp(-t * 3.5)
        left = mono * np.where(np.sin(t * 61) > 0, 1, .35)
        right = mono * np.where(np.sin(t * 61) > 0, .35, 1)
        return np.vstack([left, right]) * .7, 0.0
    if kind == 'shatter':
        n = int(1.4 * RATE)
        t = np.arange(n) / RATE
        out = np.zeros((2, n))
        thump = np.sin(2 * np.pi * np.cumsum(60 + 90 * np.exp(-t * 40)) / RATE) * np.exp(-t * 11)
        out += _pan(thump, .9, .9)
        burst = _onepole(rng.standard_normal(n), 2500, high=True) * np.exp(-t * 14) * .7
        out += _pan(burst, .8, .8)
        for _ in range(70):
            start = int(min(.75, rng.exponential(.14)) * RATE)
            freq = rng.uniform(2200, 9500)
            decay = rng.uniform(25, 90)
            length = min(n - start, int(.25 * RATE))
            g = np.arange(length) / RATE
            grain = np.sin(2 * np.pi * freq * g + rng.uniform(0, 6.28)) * np.exp(-g * decay) * rng.uniform(.08, .3)
            pan = rng.uniform(0, 1)
            out[0, start:start + length] += grain * (1 - pan * .8)
            out[1, start:start + length] += grain * (.2 + pan * .8)
        return _reverb(out, .9, .22, rng), 0.0
    if kind == 'tick':
        # Split-flap clack: two short damped resonances (the flap and its stop) with a tiny noise edge.
        n = int(.12 * RATE)
        t = np.arange(n) / RATE
        flap = np.sin(2 * np.pi * 2900 * t) * np.exp(-t * 260) * .8 + np.sin(2 * np.pi * 1450 * t + .7) * np.exp(-t * 150) * .45
        stop = np.zeros(n)
        k = int(.011 * RATE)
        stop[k:] = np.sin(2 * np.pi * 820 * t[:n - k]) * np.exp(-t[:n - k] * 120) * .5
        edge = _onepole(rng.standard_normal(n), 4000, high=True) * np.exp(-t * 900) * .3
        return _reverb(_pan(flap + stop + edge, 1, .9), .18, .05, rng, tone=5000), 0.0
    # riser: detuned saws and noise sweeping up, cut exactly on the hit
    length = 1.6
    n = int(length * RATE)
    t = np.arange(n) / RATE
    u = t / length
    freq = 180 * (9 ** u)
    saw = sum((2 * ((np.cumsum(freq * d) / RATE) % 1) - 1) for d in (1, 1.007, .993)) / 3
    noise = _svf_bandpass(rng.standard_normal(n), 400 * (14 ** u), 1.6)
    env = u ** 2.4 * np.minimum(1, (length - t) / .015)
    mono = (saw * .45 + noise * .9) * env
    stereo = np.vstack([mono * (1 - .3 * np.sin(t * 9)), mono * (1 - .3 * np.cos(t * 9))])
    return stereo, length


def _write_wav(path: Path, stereo):
    import numpy as np
    data = (np.clip(stereo, -1, 1).T * 32767).astype('<i2')
    pending = path.with_suffix('.tmp')
    with wave.open(str(pending), 'wb') as handle:
        handle.setnchannels(2)
        handle.setsampwidth(2)
        handle.setframerate(RATE)
        handle.writeframes(data.tobytes())
    pending.replace(path)


def _read_wav(path: Path):
    import numpy as np
    with wave.open(str(path), 'rb') as handle:
        raw = handle.readframes(handle.getnframes())
    return np.frombuffer(raw, '<i2').reshape(-1, 2).T.astype(np.float64) / 32767


_SFX_LOCK = threading.Lock()


def sfx_file(kind: str) -> Path:
    if kind not in SFX_KINDS:
        raise ValueError('Unknown sound effect')
    path = SFX_DIR / f'v2-{kind}.wav'
    meta = SFX_DIR / f'v2-{kind}.json'
    with _SFX_LOCK:
        if not path.exists() or not meta.exists():
            import numpy as np
            stereo, anchor = _synth(kind)
            peak = float(np.abs(stereo).max()) or 1.0
            stereo = stereo / peak * 10 ** (-3 / 20)  # every effect peaks at −3 dBFS
            _write_wav(path, stereo)
            meta.write_text(json.dumps({'anchor': anchor, 'duration': stereo.shape[1] / RATE}))
    return path


def sfx_meta():
    result = {}
    for kind in SFX_KINDS:
        sfx_file(kind)
        result[kind] = {**json.loads((SFX_DIR / f'v2-{kind}.json').read_text()), 'url': f'/api/motion/sfx/{kind}.wav'}
    return result


def render_sfx_track(events, duration, destination: Path):
    """Mix the motion effects into one stereo WAV covering [0, duration]. Gains come from the engine
    (which already lowers effects under speech); a soft ceiling keeps the bus from ever clipping."""
    import numpy as np
    meta = sfx_meta()
    total = int(math.ceil(duration * RATE))
    bus = np.zeros((2, total))
    cache = {}
    for event in events:
        event = event if isinstance(event, dict) else event.model_dump()
        kind = event['kind']
        if kind not in cache:
            cache[kind] = _read_wav(sfx_file(kind))
        sound = cache[kind]
        start = int(round((event['t'] - meta[kind]['anchor']) * RATE))
        head = max(0, -start)
        start = max(0, start)
        length = min(sound.shape[1] - head, total - start)
        if length > 0:
            bus[:, start:start + length] += sound[:, head:head + length] * float(event['gain'])
    ceiling = 10 ** (-4 / 20)
    bus = np.tanh(bus / ceiling) * ceiling
    _write_wav(destination, bus)
    return destination


# ---------------------------------------------------------------- face track

def _map_box(box, frame_w, frame_h, width, height, fit):
    x, y, w, h = box
    scale = max(width / frame_w, height / frame_h) if fit == 'fill' else min(width / frame_w, height / frame_h)
    ox, oy = (width - frame_w * scale) / 2, (height - frame_h * scale) / 2
    left, top = (x * scale + ox) / width, (y * scale + oy) / height
    right, bottom = left + w * scale / width, top + h * scale / height
    left, top, right, bottom = max(0, left), max(0, top), min(1, right), min(1, bottom)
    if right - left < .01 or bottom - top < .01:
        return None
    return [round(left, 3), round(top, 3), round(right - left, 3), round(bottom - top, 3)]


def clip_faces(path, start, end, width, height, fit):
    """Largest faces every 0.4 s inside one clip, in output-frame fractions [x, y, w, h], clip-local time."""
    try:
        import cv2
    except ImportError:
        return []
    cascade = cv2.CascadeClassifier(cv2.data.haarcascades + 'haarcascade_frontalface_default.xml')
    cap = cv2.VideoCapture(str(path))
    samples = []
    try:
        step = max(.4, (end - start) / 60)
        pos = start
        while pos < end - .02:
            cap.set(cv2.CAP_PROP_POS_MSEC, pos * 1000)
            ok, frame = cap.read()
            if not ok:
                break
            h, w = frame.shape[:2]
            factor = min(1, 480 / max(w, h))
            small = cv2.resize(frame, (max(1, round(w * factor)), max(1, round(h * factor))))
            found = cascade.detectMultiScale(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY), 1.15, 5, minSize=(24, 24))
            boxes = sorted(([fx / factor, fy / factor, fw / factor, fh / factor] for fx, fy, fw, fh in found), key=lambda b: -b[2] * b[3])[:3]
            mapped = [m for m in (_map_box(b, w, h, width, height, fit) for b in boxes) if m]
            samples.append({'t': round(pos - start, 3), 'faces': mapped})
            pos += step
    finally:
        cap.release()
    return samples


def face_track(fmt, fit, clips, resolve):
    """Faces on the output timeline. Each clip is cached on disk, keyed by media, cut and framing."""
    width, height = VIDEO_SIZES[fmt]
    track, offset = [], 0.0
    for clip in clips:
        clip = clip if isinstance(clip, dict) else clip.model_dump()
        length = clip['end'] - clip['start']
        key = hashlib.sha256(f"faces-v1:{clip['media_kind']}:{clip['media_id']}:{clip['start']:.3f}:{clip['end']:.3f}:{fmt}:{fit}".encode()).hexdigest()
        cached = FACES_DIR / f'{key}.json'
        if cached.exists():
            samples = json.loads(cached.read_text())
        else:
            try:
                info = resolve(clip['media_kind'], clip['media_id'])
                samples = clip_faces(safe_path(info['path']), clip['start'], clip['end'], width, height, fit)
            except (ValueError, OSError):
                samples = []
            pending = cached.with_suffix('.tmp')
            pending.write_text(json.dumps(samples))
            pending.replace(cached)
        track += [{'t': round(s['t'] + offset, 3), 'faces': s['faces']} for s in samples]
        offset += length
    return track


# ---------------------------------------------------------------- overlay tasks

class Task:
    def __init__(self, key, spec):
        self.id = db.uid()
        self.key = key
        self.spec = spec
        self.width, self.height, self.fps = spec['width'], spec['height'], spec['fps']
        self.total = max(1, int(math.ceil(spec['duration'] * spec['fps'] - 1e-6)))
        self.state = 'pending'
        self.token = None
        self.seen = time.time()
        self.created = time.time()
        self.frames = 0
        self.proc = None
        self.error = None
        self.lock = threading.Lock()
        self.folder = DATA / 'temp' / f'motion-{self.id}'
        self.zero = bytes(self.width * 4 * self.height)

    def open(self):
        self.close(kill=True)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.frames = 0
        self.proc = subprocess.Popen(
            [FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba',
             '-s', f'{self.width}x{self.height}', '-framerate', str(self.fps), '-i', '-',
             '-c:v', 'qtrle', '-pix_fmt', 'argb', str(self.folder / 'overlay.mov')],
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, **ISOLATED)

    def close(self, kill=False):
        proc, self.proc = self.proc, None
        if not proc:
            return None
        if kill:
            proc.kill()
            proc.wait()
            return None
        proc.stdin.close()
        error = proc.stderr.read().decode(errors='replace')
        proc.wait()
        return error if proc.returncode else None

    def write(self, data: bytes):
        """Frames arrive as [uint32 top row, uint32 row count, rows × width × 4 bytes of RGBA] each."""
        row = self.width * 4
        view = memoryview(data)
        cursor = 0
        while cursor < len(view):
            if self.frames >= self.total:
                raise ValueError('Too many motion frames')
            if len(view) - cursor < 8:
                raise ValueError('Broken motion frame header')
            top = int.from_bytes(view[cursor:cursor + 4], 'little')
            rows = int.from_bytes(view[cursor + 4:cursor + 8], 'little')
            cursor += 8
            if top + rows > self.height or len(view) - cursor < rows * row:
                raise ValueError('Broken motion frame')
            out = self.proc.stdin
            out.write(self.zero[:top * row])
            out.write(view[cursor:cursor + rows * row])
            out.write(self.zero[:(self.height - top - rows) * row])
            cursor += rows * row
            self.frames += 1


TASKS: dict[str, Task] = {}
TASKS_LOCK = threading.Lock()


def spec_key(spec):
    return hashlib.sha256(json.dumps(spec, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def cached_overlay(key):
    folder = CACHE_DIR / key
    meta = folder / 'meta.json'
    if meta.exists() and (folder / 'overlay.mov').exists():
        data = json.loads(meta.read_text())
        folder.touch()
        return {'video': folder / 'overlay.mov', 'events': data.get('events', []), 'frames': data.get('frames')}
    return None


def ensure_overlay(spec, job_id, progress=None):
    """Block until the app window has rendered the motion layer for `spec` (or reuse the cached one)."""
    key = spec_key(spec)
    ready = cached_overlay(key)
    if ready:
        return ready
    task = Task(key, spec)
    with TASKS_LOCK:
        TASKS[task.id] = task
    waiting_since = time.time()
    try:
        while True:
            check_job(job_id)
            with task.lock:
                state, frames, error = task.state, task.frames, task.error
                if state in ('claimed', 'rendering') and time.time() - task.seen > LEASE_SECONDS:
                    # The window was closed or reloaded: let the next one start over.
                    task.close(kill=True)
                    task.state, task.token, task.frames = 'pending', None, 0
                    waiting_since = time.time()
                    state = 'pending'
            if state == 'done':
                return cached_overlay(key)
            if state == 'failed':
                raise ValueError(error or 'Не удалось отрисовать Motion 3D')
            if state == 'pending' and time.time() - waiting_since > CLAIM_TIMEOUT:
                raise ValueError('Motion 3D рисуется в окне приложения. Откройте VDS Shorts Factory и запустите создание видео ещё раз.')
            if progress:
                progress(state, frames, task.total)
            time.sleep(.25)
    finally:
        with TASKS_LOCK:
            TASKS.pop(task.id, None)
        with task.lock:
            task.close(kill=True)
        import shutil
        shutil.rmtree(task.folder, ignore_errors=True)


def _task(task_id, token=None):
    with TASKS_LOCK:
        task = TASKS.get(task_id)
    if not task:
        raise HTTPException(404, 'Задача Motion 3D не найдена')
    if token is not None and task.token != token:
        raise HTTPException(409, 'Задачу Motion 3D рисует другое окно')
    return task


def _probe_frames(path):
    result = subprocess.run([FFPROBE, '-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries',
                             'stream=nb_read_packets,width,height,pix_fmt', '-of', 'json', str(path)],
                            capture_output=True, text=True, timeout=120)
    stream = json.loads(result.stdout or '{}').get('streams', [{}])[0]
    return int(stream.get('nb_read_packets', 0)), stream


# ---------------------------------------------------------------- API

router = APIRouter(prefix='/api/motion')


@router.get('/sfx')
def sfx_list():
    return {'kinds': sfx_meta(), 'rate': RATE}


@router.get('/sfx/{name}')
def sfx_download(name: str):
    kind = name.removesuffix('.wav')
    if kind not in SFX_KINDS:
        raise HTTPException(404, 'Нет такого звука')
    return FileResponse(sfx_file(kind), media_type='audio/wav', headers={'Cache-Control': 'max-age=86400'})


@router.post('/faces')
def faces_endpoint(request: FaceRequest):
    from .montage import resolve
    return {'faces': face_track(request.format, request.fit, request.clips, resolve)}


@router.get('/tasks')
def list_tasks():
    now = time.time()
    with TASKS_LOCK:
        tasks = list(TASKS.values())
    return [{'id': t.id, 'engine': t.spec.get('engine'), 'total': t.total, 'state': t.state, 'frames': t.frames}
            for t in tasks if t.state == 'pending' or (t.state in ('claimed', 'rendering') and now - t.seen > LEASE_SECONDS)]


@router.post('/tasks/{task_id}/claim')
def claim_task(task_id: str):
    task = _task(task_id)
    with task.lock:
        if task.state not in ('pending', 'claimed', 'rendering') or (task.state != 'pending' and time.time() - task.seen <= LEASE_SECONDS):
            raise HTTPException(409, 'Задачу Motion 3D уже рисует другое окно')
        task.open()
        task.state, task.token, task.seen = 'claimed', db.uid(), time.time()
        return {'token': task.token, 'spec': task.spec, 'total': task.total}


@router.post('/tasks/{task_id}/frames')
async def task_frames(task_id: str, token: str, start: int, request: Request):
    import asyncio
    task = _task(task_id, token)
    data = await request.body()

    def write():
        with task.lock:
            if task.token != token or not task.proc:
                raise HTTPException(409, 'Задачу Motion 3D рисует другое окно')
            if start != task.frames:
                raise HTTPException(409, f'expected-frame:{task.frames}')
            task.state, task.seen = 'rendering', time.time()
            task.write(data)
            return task.frames
    try:
        return {'frames': await asyncio.to_thread(write)}
    except (BrokenPipeError, OSError):
        raise ValueError('FFmpeg остановился при записи слоя Motion 3D')


@router.post('/tasks/{task_id}/finish')
def finish_task(task_id: str, token: str, body: FinishBody):
    import shutil
    task = _task(task_id, token)
    with task.lock:
        if task.frames != task.total or body.frames != task.total:
            raise ValueError(f'Motion 3D: получено {task.frames} кадров из {task.total}')
        error = task.close()
        if error:
            task.state, task.error = 'failed', 'FFmpeg: ' + error.strip()[:300]
            raise ValueError(task.error)
        video = task.folder / 'overlay.mov'
        frames, stream = _probe_frames(video)
        if frames != task.total or (stream.get('width'), stream.get('height')) != (task.width, task.height):
            task.state, task.error = 'failed', f'Слой Motion 3D повреждён: {frames} кадров из {task.total}'
            raise ValueError(task.error)
        target = CACHE_DIR / task.key
        shutil.rmtree(target, ignore_errors=True)
        target.mkdir(parents=True)
        shutil.move(str(video), target / 'overlay.mov')
        (target / 'meta.json').write_text(json.dumps({'frames': frames, 'engine': task.spec.get('engine'), 'created_at': time.time(),
                                                      'events': [e.model_dump() for e in body.events]}))
        task.state = 'done'
    prune_cache(keep=task.key)
    return {'done': True, 'frames': frames}


def prune_cache(keep=None, entries=6, max_age=7 * 86400):
    """Layers are large (lossless RLE): keep the newest few for re-renders, drop the rest."""
    import shutil
    folders = sorted((p for p in CACHE_DIR.iterdir() if p.is_dir()), key=lambda p: p.stat().st_mtime, reverse=True)
    for n, folder in enumerate(folders):
        if folder.name != keep and (n >= entries or time.time() - folder.stat().st_mtime > max_age):
            shutil.rmtree(folder, ignore_errors=True)


@router.post('/tasks/{task_id}/fail')
def fail_task(task_id: str, token: str, body: FailBody):
    task = _task(task_id, token)
    with task.lock:
        task.close(kill=True)
        task.state, task.error = 'failed', 'Motion 3D: ' + (body.error.strip() or 'ошибка отрисовки в окне приложения')
    return {'failed': True}
