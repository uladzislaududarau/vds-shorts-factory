"""Cinematic Motion Captions: sound effects, overlay task protocol and the montage render with a 3D layer.

The browser engine itself is exercised by the browser QA; here a fake "app window" claims the overlay
task over HTTP exactly like frontend/src/motion/service.tsx and streams known pixels."""
import json
import threading
import time

import numpy as np
import pytest

from backend import db, motion
from backend.config import DATA, FFMPEG
from backend.media import run
from tests.test_montage import media, run_job, keep_montage_folders_clean  # noqa: F401  (fixtures)


@pytest.fixture(autouse=True)
def isolated_motion_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(motion, 'CACHE_DIR', tmp_path / 'motion-cache')
    monkeypatch.setattr(motion, 'FACES_DIR', tmp_path / 'motion-faces')
    (tmp_path / 'motion-cache').mkdir()
    (tmp_path / 'motion-faces').mkdir()
    motion.TASKS.clear()


def test_sound_effects_are_deterministic_and_peak_at_minus_3_dbfs(tmp_path, monkeypatch):
    monkeypatch.setattr(motion, 'SFX_DIR', tmp_path)
    meta = motion.sfx_meta()
    assert set(meta) == set(motion.SFX_KINDS)
    first = {k: (tmp_path / f'v2-{k}.wav').read_bytes() for k in motion.SFX_KINDS}
    for k in motion.SFX_KINDS:
        sound = motion._read_wav(tmp_path / f'v2-{k}.wav')
        assert abs(20 * np.log10(np.abs(sound).max()) + 3) < .2, k
        assert 0 <= meta[k]['anchor'] <= meta[k]['duration']
        (tmp_path / f'v2-{k}.wav').unlink()
    motion.sfx_meta()
    assert all((tmp_path / f'v2-{k}.wav').read_bytes() == first[k] for k in motion.SFX_KINDS)
    assert meta['riser']['anchor'] == meta['riser']['duration']  # a riser ends exactly on the hit


def test_sfx_track_lands_each_hit_on_its_frame(tmp_path):
    out = motion.render_sfx_track([{'kind': 'slam', 't': 1.0, 'gain': .8}, {'kind': 'riser', 't': 2.5, 'gain': .5}], 3.0, tmp_path / 'sfx.wav')
    track = np.abs(motion._read_wav(out)).max(axis=0)
    assert len(track) == 3 * motion.RATE
    onset = int(np.argmax(track[int(.9 * motion.RATE):] > .05)) + int(.9 * motion.RATE)
    assert abs(onset / motion.RATE - 1.0) < .004
    assert track[:int(.85 * motion.RATE)].max() < .01          # silence before the hit (riser starts at 0.9 s)
    assert track[int(2.35 * motion.RATE):int(2.49 * motion.RATE)].max() > track[int(1.0 * motion.RATE)] * .2  # riser swells into 2.5 s
    assert track.max() <= 10 ** (-4 / 20) + 1e-3                  # soft ceiling


def test_old_caption_styles_stay_classic():
    from backend.montage import MontagePlan
    plan = MontagePlan.model_validate({'subtitles': {'template': 'bold'}})
    assert plan.subtitles.mode == 'classic' and plan.subtitles.motion.style == 'smart'
    with pytest.raises(Exception):
        MontagePlan.model_validate({'subtitles': {'mode': 'motion', 'motion': {'style': 'disco'}}})


def test_face_boxes_follow_the_framing():
    # A face in the middle of a 16:9 frame placed into 9:16 with "fit": scaled to the width, centred vertically.
    box = motion._map_box([860, 440, 200, 200], 1920, 1080, 1080, 1920, 'fit')
    assert box[0] == pytest.approx(.448, abs=.002) and box[2] == pytest.approx(.104, abs=.002)
    assert box[1] == pytest.approx((1920 - 607.5) / 2 / 1920 + 440 * .5625 / 1920, abs=.002)
    # With "fill" the same face is cropped around the centre and gets much bigger.
    fill = motion._map_box([860, 440, 200, 200], 1920, 1080, 1080, 1920, 'fill')
    assert fill[2] > box[2] * 3


class FakeWindow(threading.Thread):
    """Plays the app window: claims the task and draws a band whose height encodes the frame number."""
    def __init__(self, client):
        super().__init__(daemon=True)
        self.client, self.spec, self.error, self.frames = client, None, None, 0

    def run(self):
        try:
            end = time.time() + 60
            while time.time() < end:
                tasks = self.client.get('/api/motion/tasks').json()
                if tasks:
                    break
                time.sleep(.1)
            task = tasks[0]
            claim = self.client.post(f'/api/motion/tasks/{task["id"]}/claim').json()
            self.spec, total, token = claim['spec'], claim['total'], claim['token']
            assert self.client.post(f'/api/motion/tasks/{task["id"]}/claim').status_code == 409  # one window at a time
            w = self.spec['width']
            body = bytearray()
            for n in range(total):
                rows = 40 + n % 7
                body += (200).to_bytes(4, 'little') + rows.to_bytes(4, 'little')
                body += bytes([255, 32, 64, 255]) * (w * rows)   # opaque red-ish band from row 200
                self.frames += 1
            # Frames must arrive in order and with the right token.
            assert self.client.post(f'/api/motion/tasks/{task["id"]}/frames?token=bad&start=0', content=b'').status_code == 409
            r = self.client.post(f'/api/motion/tasks/{task["id"]}/frames?token={token}&start=0', content=bytes(body),
                                 headers={'Content-Type': 'application/octet-stream'})
            assert r.status_code == 200, r.text
            r = self.client.post(f'/api/motion/tasks/{task["id"]}/finish?token={token}',
                                 json={'frames': total, 'events': [{'kind': 'slam', 't': .5, 'gain': .7}]})
            assert r.status_code == 200, r.text
        except BaseException as error:  # reported by the test
            self.error = error


@pytest.mark.parametrize('fmt,height', [('9:16', 1920), ('1:1', 1080), ('4:5', 1350)])
def test_montage_render_composites_the_motion_layer_and_reuses_it(client, media, tmp_path, fmt, height):
    wide, tall, music = media
    project = client.post('/api/montage/projects', json={'title': 'Motion 3D'}).json()
    plan = {'format': fmt, 'fps': 30,
            'clips': [{'id': 'c1', 'media_kind': 'upload', 'media_id': wide['id'], 'start': 0, 'end': 2, 'volume': 1}],
            'subtitles': {'mode': 'motion', 'motion': {'style': 'monumental', 'avoid_faces': False,
                                                      'size_scale': 1.25, 'vertical_offset': -.15}},
            'caption_edits': {'c1': [{'word': 'Субтитры', 'start': .2, 'end': .8}, {'word': 'в объёме', 'start': .9, 'end': 1.6}]}}
    saved = client.put(f'/api/montage/projects/{project["id"]}', json={'title': 'Motion 3D', 'plan': plan}).json()
    faces = client.post('/api/motion/faces', json={'format': fmt})
    assert faces.status_code == 200 and faces.json() == {'faces': []}
    window = FakeWindow(client)
    window.start()
    job = run_job('montage', saved, saved['plan'])
    window.join(5)
    assert window.error is None, window.error
    # The window received the server's own words on the output timeline and the full style.
    assert [w['word'] for w in window.spec['words']] == ['Субтитры', 'в объёме']
    assert window.spec['style']['motion']['style'] == 'monumental' and window.spec['fps'] == 30
    assert window.spec['style']['motion']['size_scale'] == 1.25
    assert window.spec['style']['motion']['vertical_offset'] == -.15
    assert (window.spec['format'], window.spec['width'], window.spec['height']) == (fmt, 1080, height)
    assert window.frames == 60
    qc = json.loads(job['checkpoints'])['qc']
    assert qc['passed'] and qc['motion_frames'] == 60 and qc['sfx_events'] == 1
    assert (qc['width'], qc['height']) == (1080, height)
    output = DATA / json.loads(job['checkpoints'])['output_path']
    try:
        frame = tmp_path / 'f.png'
        run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', '-ss', '1.0', '-i', output, '-frames:v', '1', '-update', '1', frame])
        from PIL import Image
        image = Image.open(frame).convert('RGB')
        r, g, b = image.getpixel((540, 220))
        assert r > 200 and g < 90 and b < 120          # the layer is on top of the picture
        assert image.getpixel((540, 900)) != (255, 32, 64)
        # Same plan again: the cached layer is reused, no window needed.
        output.unlink()
        again = run_job('montage', saved, saved['plan'])
        assert json.loads(again['checkpoints'])['qc']['motion_frames'] == 60
        (DATA / json.loads(again['checkpoints'])['output_path']).unlink(missing_ok=True)
    finally:
        output.unlink(missing_ok=True)
        output.with_suffix('.srt').unlink(missing_ok=True)


def test_window_failure_fails_the_render_with_its_reason(client, media):
    wide = media[0]
    project = client.post('/api/montage/projects', json={'title': 'Fail'}).json()
    plan = {'clips': [{'id': 'c1', 'media_kind': 'upload', 'media_id': wide['id'], 'start': 0, 'end': 1}],
            'subtitles': {'mode': 'motion', 'motion': {'avoid_faces': False}},
            'caption_edits': {'c1': [{'word': 'Ошибка', 'start': .1, 'end': .6}]}}
    saved = client.put(f'/api/montage/projects/{project["id"]}', json={'title': 'Fail', 'plan': plan}).json()

    def fail():
        while not client.get('/api/motion/tasks').json():
            time.sleep(.05)
        task = client.get('/api/motion/tasks').json()[0]
        token = client.post(f'/api/motion/tasks/{task["id"]}/claim').json()['token']
        client.post(f'/api/motion/tasks/{task["id"]}/fail?token={token}', json={'error': 'WebGL context lost'})
    threading.Thread(target=fail, daemon=True).start()
    with pytest.raises(ValueError, match='WebGL context lost'):
        run_job('montage', saved, saved['plan'])


def test_every_frontend_style_is_accepted_by_the_server():
    """The style list exists twice (Python schema, TypeScript catalog): they must not drift apart."""
    import re
    from pathlib import Path
    from backend.montage import MontagePlan
    source = (Path(__file__).resolve().parents[1] / 'frontend/src/motion/styles.ts').read_text(encoding='utf-8')
    order = re.findall(r"'(\w+)'", re.search(r'MINIMAL_ORDER:StyleId\[\]=\[(.*?)\]', source).group(1)
                       + re.search(r'BOLD_ORDER:StyleId\[\]=\[(.*?)\]', source).group(1))
    assert set(order) | {'smart'} == set(motion.STYLES) and len(order) == 16
    for style in motion.STYLES:
        plan = MontagePlan.model_validate({'subtitles': {'mode': 'motion', 'motion': {'style': style}}})
        assert plan.subtitles.motion.style == style
    ts_engine = re.search(r"ENGINE='([^']+)'", (Path(__file__).resolve().parents[1] / 'frontend/src/motion/types.ts').read_text()).group(1)
    assert ts_engine == motion.ENGINE  # a stale window must never draw layers for a newer server
