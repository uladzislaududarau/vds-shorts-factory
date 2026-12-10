"""Montage editor: join several short clips, trim them, lay extra audio and burn captions.

A project is one JSON plan (MontagePlan) with a revision counter. Rendering and
speech recognition run as persistent queue jobs (kinds 'montage' and
'montage_words') that share the FFmpeg/Whisper semaphores with the rest of the farm.
"""
import asyncio
import hashlib
import json
import math
import shutil
import sys
import time
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import Field, model_validator

from . import db
from .config import DATA, FFMPEG, FFPROBE, safe_path, redact
from .media import run, probe, thumbnail, check_space, check_job
from .schemas import StrictModel, VideoAspect, WordTimestamp, VIDEO_SIZES
from .montage_captions import CaptionStyle, template_list, render_concat, srt, preview_png, preview_key

ROOT_DIR = DATA / 'montage'
MEDIA_DIR = ROOT_DIR / 'media'
WORDS_DIR = ROOT_DIR / 'words'
PREVIEW_DIR = ROOT_DIR / 'previews'
for folder in (MEDIA_DIR, WORDS_DIR, PREVIEW_DIR):
    folder.mkdir(parents=True, exist_ok=True)

VIDEO_EXT = {'.mp4', '.mov', '.mkv', '.webm'}
AUDIO_EXT = {'.mp3': 'mp3', '.wav': 'wav', '.m4a': 'mov', '.aac': 'aac', '.ogg': 'ogg', '.flac': 'flac'}
ID = r'^[0-9a-f]{32}$'
ITEM_ID = r'^[A-Za-z0-9_-]{1,40}$'
MAX_DURATION = 600
MAX_AUDIO_DURATION = 3 * 3600
MAX_LANES = 8
VOICE_CHARS = 5000
# Under a voiceover, music keeps this share of its volume; the change ramps over DUCK_RAMP seconds.
DUCK_LEVEL = .35
DUCK_RAMP = .3

# ---------------------------------------------------------------- schemas

class ClipItem(StrictModel):
    id: str = Field(pattern=ITEM_ID)
    media_kind: Literal['upload', 'source', 'render']
    media_id: str = Field(pattern=ID)
    start: float = Field(ge=0)
    end: float = Field(gt=0)
    volume: float = Field(default=1, ge=0, le=2)
    muted: bool = False
    captions: bool = True

    @model_validator(mode='after')
    def ordered(self):
        if self.end - self.start < .2:
            raise ValueError('Клип должен длиться не меньше 0,2 секунды')
        return self

class AudioItem(StrictModel):
    id: str = Field(pattern=ITEM_ID)
    # 'music' = generated background track; 'voice' = generated narration of the editor's text.
    kind: Literal['file', 'music', 'voice'] = 'file'
    label: str = Field(default='', max_length=120)
    media_id: str = Field(pattern=ID)
    at: float = Field(default=0, ge=0, le=MAX_AUDIO_DURATION)
    offset: float = Field(default=0, ge=0)
    duration: float = Field(gt=0, le=MAX_AUDIO_DURATION)
    volume: float = Field(default=.8, ge=0, le=2)
    fade_in: float = Field(default=0, ge=0, le=10)
    fade_out: float = Field(default=1, ge=0, le=10)
    # Timeline layer: tracks on different layers play together; the render mixes every layer.
    lane: int = Field(default=0, ge=0, le=MAX_LANES - 1)

class MontagePlan(StrictModel):
    format: VideoAspect = '9:16'
    fit: Literal['blur', 'fill', 'fit'] = 'blur'
    fps: Literal[30, 60] = 30
    quality: int = Field(default=20, ge=16, le=30)
    normalize: bool = True
    # Music and other added audio get quieter while an AI voiceover speaks.
    duck: bool = True
    clips: list[ClipItem] = Field(default_factory=list, max_length=40)
    audio: list[AudioItem] = Field(default_factory=list, max_length=30)
    audio_lanes: int = Field(default=1, ge=1, le=MAX_LANES)
    subtitles: CaptionStyle = Field(default_factory=CaptionStyle)
    language: str = Field(default='auto', pattern=r'^(auto|[a-z]{2,3})$')
    caption_edits: dict[str, list[WordTimestamp]] = Field(default_factory=dict, max_length=40)
    # Where caption words come from: the clips' own speech (Whisper) or the AI voiceover track(s).
    caption_source: Literal['clips', 'voice'] = 'clips'
    # Manual corrections of voiceover words, keyed by the voice media id, in the audio file's own time.
    voice_edits: dict[str, list[WordTimestamp]] = Field(default_factory=dict, max_length=10)

    @model_validator(mode='after')
    def consistent(self):
        ids = [c.id for c in self.clips] + [a.id for a in self.audio]
        if len(ids) != len(set(ids)):
            raise ValueError('Повторяющиеся идентификаторы элементов монтажа')
        if self.duration() > MAX_DURATION:
            raise ValueError('Монтаж не может быть длиннее 10 минут')
        return self

    def duration(self):
        return sum(c.end - c.start for c in self.clips)

class ProjectSave(StrictModel):
    title: str = Field(min_length=1, max_length=120)
    plan: MontagePlan
    revision: int | None = None

class ProjectCreate(StrictModel):
    title: str = Field(default='Новый монтаж', min_length=1, max_length=120)

# Eleven Music understands English briefs best; the UI shows Russian labels.
MUSIC_STYLES = {
    'kids': ('Детская / мультик', 'Playful whimsical children\'s cartoon music, light and cheerful, pizzicato strings, glockenspiel, ukulele, bouncy rhythm, warm and friendly.'),
    'action': ('Экшен', 'High-energy action soundtrack, driving hybrid orchestral percussion, aggressive synth bass, pounding drums, rising tension and powerful hits.'),
    'epic': ('Эпик / кино', 'Epic cinematic orchestral score, big brass, choir-like pads, taiko drums, heroic and inspiring build-up.'),
    'fun': ('Весёлая / поп', 'Upbeat feel-good pop instrumental, catchy groove, claps, bright synths and guitar, positive summer vibe.'),
    'chill': ('Спокойная / lo-fi', 'Relaxed lo-fi chill hop instrumental, mellow electric piano, soft vinyl texture, laid-back drums.'),
    'tension': ('Напряжение / триллер', 'Dark suspenseful thriller underscore, pulsing low synths, ticking percussion, eerie textures, slow-building tension.'),
    'romantic': ('Романтика', 'Warm romantic emotional instrumental, soft piano, gentle strings, tender and heartfelt.'),
    'sport': ('Спорт / электроника', 'Energetic electronic sport anthem, EDM drive, punchy kick, motivating build and drop.'),
    'hiphop': ('Хип-хоп / бит', 'Modern hip-hop trap beat instrumental, deep 808 bass, crisp hi-hats, confident swagger.'),
    'inspire': ('Вдохновляющая', 'Inspirational uplifting instrumental, bright piano and plucks, steady build, optimistic and motivating.'),
    'comedy': ('Комедия / забавная', 'Quirky comedic instrumental, bouncy bassoon and pizzicato, playful mischievous mood.'),
    'horror': ('Хоррор / мистика', 'Creepy horror ambience instrumental, dissonant strings, deep drones, unsettling atmosphere.'),
    'custom': ('Своё описание', ''),
}
TEMPOS = {'auto': ('Авто', ''), 'slow': ('Медленно', 'Slow tempo, around 70 BPM.'),
          'medium': ('Средне', 'Medium tempo, around 100 BPM.'), 'fast': ('Быстро', 'Fast tempo, around 128 BPM.')}
MUSIC_PREFIX = ('Create an independent original instrumental composition, not a recreation of any existing song, melody or recording. '
                'No vocals or spoken words. ')

class VoiceRequest(StrictModel):
    text: str = Field(min_length=1, max_length=VOICE_CHARS)
    voice_id: str = Field(pattern=r'^[A-Za-z0-9_.:-]{1,180}$')
    voice_name: str = Field(default='', max_length=100)
    model_id: str = Field(default='', pattern=r'^[a-z0-9_]{0,60}$')
    speed: float = Field(default=1, ge=.7, le=1.2)
    stability: float = Field(default=.5, ge=0, le=1)
    similarity: float = Field(default=.75, ge=0, le=1)
    style: float = Field(default=0, ge=0, le=1)
    speaker_boost: bool = True
    fresh: bool = False
    consent: Literal[True]

    def voice_settings(self):
        values = {'stability': round(self.stability, 2), 'similarity_boost': round(self.similarity, 2),
                  'style': round(self.style, 2), 'use_speaker_boost': self.speaker_boost, 'speed': round(self.speed, 2)}
        # Untouched sliders keep the voice's own settings from the ElevenLabs account.
        return None if values == {'stability': .5, 'similarity_boost': .75, 'style': 0, 'use_speaker_boost': True, 'speed': 1} else values

class MusicRequest(StrictModel):
    style: Literal['kids', 'action', 'epic', 'fun', 'chill', 'tension', 'romantic', 'sport', 'hiphop', 'inspire', 'comedy', 'horror', 'custom']
    tempo: Literal['auto', 'slow', 'medium', 'fast'] = 'auto'
    notes: str = Field(default='', max_length=400)
    consent: Literal[True]

    @model_validator(mode='after')
    def described(self):
        if self.style == 'custom' and len(self.notes.strip()) < 5:
            raise ValueError('Опишите, какую музыку вы хотите, хотя бы несколькими словами')
        return self

def music_prompt(request: MusicRequest, duration):
    parts = [MUSIC_PREFIX, MUSIC_STYLES[request.style][1], TEMPOS[request.tempo][1]]
    if request.notes.strip():
        parts.append('Editor\'s wishes (follow them): ' + ' '.join(request.notes.split()))
    parts.append(f'Background score for a {round(duration)}-second short video edit: consistent energy that sits under the clips\' own sound, '
                 'starts right away and ends naturally at the very end.')
    return ' '.join(p for p in parts if p)[:2000]

# ---------------------------------------------------------------- storage

def project_or_404(pid):
    row = db.one('SELECT * FROM montage_projects WHERE id=?', (pid,))
    if not row:
        raise HTTPException(404, 'Монтаж не найден')
    return row

def probe_audio(path: Path):
    demuxer = AUDIO_EXT.get(path.suffix.lower())
    if not demuxer:
        raise ValueError('Поддерживаются аудиофайлы MP3, WAV, M4A, AAC, OGG, FLAC')
    raw = json.loads(run([FFPROBE, '-v', 'error', '-protocol_whitelist', 'file,pipe', '-f', demuxer,
                          '-show_format', '-show_streams', '-of', 'json', path], timeout=60))
    if not any(s['codec_type'] == 'audio' for s in raw.get('streams', [])):
        raise ValueError('Файл не содержит звуковую дорожку')
    duration = float(raw.get('format', {}).get('duration', 0) or 0)
    if not 0 < duration < MAX_AUDIO_DURATION:
        raise ValueError('Длительность аудио не определена или больше 3 часов')
    return {'duration': duration, 'width': 0, 'height': 0, 'has_audio': 1}

def register_media(path: Path, name: str):
    """Validate an uploaded file by its content, deduplicate by SHA-256 and move it into the montage library."""
    ext = path.suffix.lower()
    kind = 'video' if ext in VIDEO_EXT else 'audio' if ext in AUDIO_EXT else None
    if not kind:
        raise ValueError('Поддерживаются видео MP4, MOV, MKV, WebM и аудио MP3, WAV, M4A, AAC, OGG, FLAC')
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 ** 2), b''):
            digest.update(chunk)
    sha = digest.hexdigest()
    old = db.one('SELECT * FROM montage_media WHERE sha256=?', (sha,))
    if old:
        return media_json(old)
    info = probe(path) if kind == 'video' else probe_audio(path)
    mid = db.uid()
    dest = MEDIA_DIR / f'{mid}{ext}'
    thumb = MEDIA_DIR / f'{mid}.jpg' if kind == 'video' else None
    try:
        path.replace(dest)
        if thumb:
            thumbnail(dest, thumb, info['duration'])
        db.execute('INSERT INTO montage_media VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                   (mid, kind, Path(name).name[:200], str(dest.relative_to(DATA)), sha, info['duration'], info['width'],
                    info['height'], info['has_audio'], str(thumb.relative_to(DATA)) if thumb else None, time.time()))
    except BaseException:
        dest.unlink(missing_ok=True)
        if thumb:
            thumb.unlink(missing_ok=True)
        raise
    return media_json(db.one('SELECT * FROM montage_media WHERE id=?', (mid,)))

def media_json(row):
    return {'id': row['id'], 'kind': row['kind'], 'name': row['name'], 'duration': row['duration'],
            'width': row['width'], 'height': row['height'], 'has_audio': bool(row['has_audio']),
            'media_url': f'/api/montage/media/{row["id"]}/file',
            'thumbnail_url': f'/api/montage/media/{row["id"]}/thumbnail' if row['thumbnail'] else None}

_PROBES = {}
def _probe_cached(path):
    stat = path.stat()
    key = (str(path), stat.st_size, stat.st_mtime_ns)
    if key not in _PROBES:
        _PROBES[key] = probe(path)
    return _PROBES[key]

def resolve(kind, media_id):
    """Where a clip's pixels come from. Never trusts a path from the client."""
    if kind == 'upload':
        row = db.one("SELECT * FROM montage_media WHERE id=? AND kind='video'", (media_id,))
        if not row:
            raise ValueError('Загруженный клип не найден')
        info = media_json(row)
        return {**info, 'path': safe_path(row['path']), 'title': row['name']}
    if kind == 'source':
        row = db.one('SELECT * FROM sources WHERE id=?', (media_id,))
        if not row or not row['path']:
            raise ValueError('Исходник клипа из библиотеки недоступен на диске')
        return {'id': row['id'], 'path': safe_path(row['path']), 'title': row['name'], 'duration': row['duration'],
                'width': row['width'], 'height': row['height'], 'has_audio': bool(row['has_audio']),
                'media_url': f'/api/sources/{row["id"]}/media',
                'thumbnail_url': f'/api/sources/{row["id"]}/thumbnail' if row['thumbnail'] else None}
    row = db.one('SELECT c.*,s.thumbnail FROM clips c JOIN sources s ON s.id=c.source_id WHERE c.id=?', (media_id,))
    if not row or not row['render_path']:
        raise ValueError('Готовый MP4 клипа из библиотеки не найден. Создайте его через Generate Reel или добавьте фрагмент.')
    path = safe_path(row['render_path'])
    if not path.exists():
        raise ValueError('Файл готового клипа удалён с диска')
    info = _probe_cached(path)
    return {'id': row['id'], 'path': path, 'title': row['title'], 'duration': info['duration'], 'width': info['width'],
            'height': info['height'], 'has_audio': bool(info['has_audio']), 'media_url': f'/api/clips/{row["id"]}/media',
            'thumbnail_url': f'/api/sources/{row["source_id"]}/thumbnail' if row['thumbnail'] else None}

def audio_media(media_id):
    row = db.one('SELECT * FROM montage_media WHERE id=?', (media_id,))
    if not row or not row['has_audio']:
        raise ValueError('Аудиофайл не найден')
    return row

def validate_media(plan: MontagePlan):
    for clip in plan.clips:
        info = resolve(clip.media_kind, clip.media_id)
        if clip.end > info['duration'] + .05:
            raise ValueError(f'Обрезка клипа «{info["title"]}» выходит за его длительность')
    for item in plan.audio:
        row = audio_media(item.media_id)
        if item.offset >= row['duration']:
            raise ValueError(f'Начало внутри файла «{row["name"]}» больше его длительности')

# ---------------------------------------------------------------- words

def whisper_model():
    return db.settings()['whisper_model']

def words_key(clip: ClipItem, language, model):
    """Uploads/renders are transcribed whole; library fragments reuse the source transcript or a range."""
    if clip.media_kind == 'source':
        if db.one('SELECT 1 FROM transcripts WHERE source_id=?', (clip.media_id,)):
            return None
        material = ['source', clip.media_id, round(clip.start, 2), round(clip.end, 2), model, language]
    elif clip.media_kind == 'render':
        path = resolve('render', clip.media_id)['path']
        stat = path.stat()
        material = ['render', clip.media_id, stat.st_size, stat.st_mtime_ns, model, language]
    else:
        material = ['upload', clip.media_id, model, language]
    return hashlib.sha256(db.dump(material).encode()).hexdigest()

def media_words(clip: ClipItem, language, model):
    """Recognised words in the clip's own media time, or None when recognition has not run yet."""
    if clip.media_kind == 'source':
        row = db.one('SELECT data FROM transcripts WHERE source_id=?', (clip.media_id,))
        if row:
            from .analysis import transcript_words
            return transcript_words(json.loads(row['data']))
    if not resolve(clip.media_kind, clip.media_id)['has_audio']:
        return []
    path = WORDS_DIR / f'{words_key(clip, language, model)}.json'
    return json.loads(path.read_text()) if path.exists() else None

def clip_words(plan: MontagePlan, clip: ClipItem, model):
    """Words inside the trimmed range, still in media time. Manual edits win."""
    if clip.id in plan.caption_edits:
        return [w.model_dump() for w in plan.caption_edits[clip.id]]
    words = media_words(clip, plan.language, model)
    if words is None:
        return None
    return [w for w in words if w['start'] >= clip.start - .025 and w['end'] <= clip.end + .025]

def missing_words(plan: MontagePlan, model):
    if not plan.subtitles.enabled or uses_voice_captions(plan):
        return []
    return [c for c in plan.clips if c.captions and clip_words(plan, c, model) is None]

# ---------------------------------------------------------------- captions from the AI voiceover

def voice_items(plan: MontagePlan):
    return [a for a in plan.audio if a.kind == 'voice']

def uses_voice_captions(plan: MontagePlan):
    return plan.caption_source == 'voice' and bool(voice_items(plan))

def voice_words_path(media_id):
    return WORDS_DIR / f'voice-{media_id}.json'

def store_voice_words(media_id, words):
    target = voice_words_path(media_id)
    pending = target.with_suffix('.tmp')
    pending.write_text(db.dump(words), encoding='utf-8')
    pending.replace(target)

def voice_media_words(media_id):
    """Words of a voiceover file in its own time: ElevenLabs timestamps, or Whisper as a fallback. None = unknown yet."""
    path = voice_words_path(media_id)
    if path.exists():
        return json.loads(path.read_text())
    alignment = cached_voice_alignment(media_id)
    if alignment:
        from .audio_replacement import alignment_words
        words = alignment_words(alignment, 0, 1)
        store_voice_words(media_id, words)
        return words
    return None

def cached_voice_alignment(media_id):
    """Find the ElevenLabs cache entry for an older montage voiceover by matching its MP3."""
    row = db.one('SELECT sha256,path FROM montage_media WHERE id=?', (media_id,))
    if not row:
        return None
    try:
        size = safe_path(row['path']).stat().st_size
    except (OSError, ValueError):
        return None
    for manifest in (DATA / 'previews' / 'voices').glob('*.json'):
        audio = manifest.with_suffix('.mp3')
        try:
            if audio.stat().st_size != size or hashlib.sha256(audio.read_bytes()).hexdigest() != row['sha256']:
                continue
            record = json.loads(manifest.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            continue
        alignment = record.get('alignment') if isinstance(record, dict) else None
        characters = alignment.get('characters') if isinstance(alignment, dict) else None
        if isinstance(characters, list) and characters and all(isinstance(char, str) for char in characters):
            return alignment
    return None

def last_voice_text(row, plan):
    if row['last_voice_text'] is not None:
        return row['last_voice_text']
    voice = next((item for item in plan.audio if item.kind == 'voice'), None)
    alignment = cached_voice_alignment(voice.media_id) if voice else None
    if alignment:
        return ''.join(alignment['characters']).strip() or None
    return None

def missing_voice(plan: MontagePlan):
    if not plan.subtitles.enabled or not uses_voice_captions(plan):
        return []
    return [a for a in voice_items(plan) if a.media_id not in plan.voice_edits and voice_media_words(a.media_id) is None]

def transcribe_voice(item: AudioItem, language, model, job_id, ffmpeg_sem, whisper_sem):
    folder = DATA / 'temp' / f'{job_id}-voice'
    folder.mkdir(parents=True, exist_ok=True)
    try:
        wav, raw = folder / 'voice.wav', folder / 'voice.json'
        with ffmpeg_sem:
            run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', '-i', safe_path(audio_media(item.media_id)['path']),
                 '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], job_id, timeout=600)
        with whisper_sem:
            run([sys.executable, '-m', 'workers.transcribe', wav, raw, model, language], job_id, timeout=3600)
        from .analysis import transcript_words
        store_voice_words(item.media_id, transcript_words(json.loads(raw.read_text())))
    finally:
        shutil.rmtree(folder, ignore_errors=True)

def voice_timeline_words(plan: MontagePlan, model=None):
    """Voiceover words on the output timeline. They follow the voice track across every clip:
    the per-clip caption switch only concerns the clips' own speech."""
    duration = plan.duration()
    result = []
    for item in voice_items(plan):
        edits = plan.voice_edits.get(item.media_id)
        words = [w if isinstance(w, dict) else w.model_dump() for w in edits] if edits is not None else voice_media_words(item.media_id)
        for w in words or []:
            if w['start'] < item.offset - .025 or w['start'] >= item.offset + item.duration:
                continue
            start = item.at + w['start'] - item.offset
            end = min(item.at + min(w['end'], item.offset + item.duration) - item.offset, duration)
            if start >= duration or end <= start:
                continue
            result.append({'word': w['word'], 'start': start, 'end': end, 'clip': -1})
    return sorted(result, key=lambda w: w['start'])

def transcribe_clip(clip: ClipItem, language, model, job_id, ffmpeg_sem, whisper_sem):
    key = words_key(clip, language, model)
    target = WORDS_DIR / f'{key}.json'
    if target.exists():
        return
    info = resolve(clip.media_kind, clip.media_id)
    folder = DATA / 'temp' / f'{job_id}-words'
    folder.mkdir(parents=True, exist_ok=True)
    try:
        wav, raw = folder / f'{clip.id}.wav', folder / f'{clip.id}.json'
        offset = clip.start if clip.media_kind == 'source' else 0
        args = [FFMPEG, '-hide_banner', '-loglevel', 'error', '-y']
        if clip.media_kind == 'source':
            args += ['-ss', f'{clip.start:.3f}', '-t', f'{clip.end - clip.start:.3f}']
        args += ['-i', info['path'], '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]
        with ffmpeg_sem:
            run(args, job_id, timeout=600)
        with whisper_sem:
            run([sys.executable, '-m', 'workers.transcribe', wav, raw, model, language], job_id, timeout=3600)
        from .analysis import transcript_words
        words = [{**w, 'start': w['start'] + offset, 'end': w['end'] + offset}
                 for w in transcript_words(json.loads(raw.read_text()))]
        pending = target.with_suffix('.tmp')
        pending.write_text(db.dump(words), encoding='utf-8')
        pending.replace(target)
    finally:
        shutil.rmtree(folder, ignore_errors=True)

def transcribe_all(plan: MontagePlan, job_id, ffmpeg_sem, whisper_sem, base=0, span=100):
    model = whisper_model()
    todo = missing_words(plan, model)
    for n, clip in enumerate(todo):
        check_job(job_id)
        db.job_update(job_id, stage=f'Распознаю речь · клип {n + 1} из {len(todo)}', progress=base + span * n / max(1, len(todo)))
        transcribe_clip(clip, plan.language, model, job_id, ffmpeg_sem, whisper_sem)
    for item in missing_voice(plan):
        check_job(job_id)
        db.job_update(job_id, stage='Распознаю AI-озвучку', progress=base + span * .9)
        transcribe_voice(item, plan.language, model, job_id, ffmpeg_sem, whisper_sem)

def timeline_words(plan: MontagePlan, model):
    """All caption words on the output timeline."""
    if uses_voice_captions(plan):
        return voice_timeline_words(plan)
    result, offset = [], 0.0
    for index, clip in enumerate(plan.clips):
        length = clip.end - clip.start
        if clip.captions:
            for w in clip_words(plan, clip, model) or []:
                start = max(offset, w['start'] - clip.start + offset)
                end = min(offset + length, w['end'] - clip.start + offset)
                if end > start:
                    result.append({'word': w['word'], 'start': start, 'end': end, 'clip': index})
        offset += length
    return result

# ---------------------------------------------------------------- render

def video_chain(index, length, fit, width, height, fps):
    src, out = f'{index}:v', f'v{index}'
    # Exact segment length: a short last frame is cloned so audio never drifts across cuts.
    head = (f'[{src}]setpts=PTS-STARTPTS,fps={fps},tpad=stop_mode=clone:stop_duration=1,'
            f'trim=duration={length:.3f},setpts=PTS-STARTPTS')
    if fit == 'fill':
        return (f'{head},scale={width}:{height}:force_original_aspect_ratio=increase,'
                f'crop={width}:{height},setsar=1,format=yuv420p[{out}]')
    if fit == 'fit':
        return (f'{head},scale={width}:{height}:force_original_aspect_ratio=decrease,'
                f'pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,format=yuv420p[{out}]')
    return (f'{head},split=2[bg{index}][fg{index}];'
            f'[bg{index}]scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},boxblur=20:2[blur{index}];'
            f'[fg{index}]scale={width}:{height}:force_original_aspect_ratio=decrease[fit{index}];'
            f'[blur{index}][fit{index}]overlay=(W-w)/2:(H-h)/2,setsar=1,format=yuv420p[{out}]')

def build_command(plan: MontagePlan, words, folder, job_id, motion=None, sfx=None):
    """`motion` = the transparent Motion 3D layer (replaces the classic captions); `sfx` = its sound effects WAV."""
    width, height = VIDEO_SIZES[plan.format]
    duration = plan.duration()
    args = [FFMPEG, '-hide_banner', '-loglevel', 'error', '-y']
    filters = []
    n = len(plan.clips)
    for index, clip in enumerate(plan.clips):
        info = resolve(clip.media_kind, clip.media_id)
        length = clip.end - clip.start
        args += ['-ss', f'{clip.start:.3f}', '-t', f'{length:.3f}', '-i', info['path']]
        filters.append(video_chain(index, length, plan.fit, width, height, plan.fps))
        if info['has_audio'] and not clip.muted and clip.volume > 0:
            filters.append(f'[{index}:a]asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,'
                           f'volume={clip.volume},apad,atrim=duration={length:.3f}[a{index}]')
        else:
            filters.append(f'anullsrc=r=48000:cl=stereo,atrim=duration={length:.3f}[a{index}]')
    filters.append(''.join(f'[v{i}][a{i}]' for i in range(n)) + f'concat=n={n}:v=1:a=1[video][clips]')
    mix = ['[clips]']
    next_input = n
    spans = voice_spans(plan, duration)
    for k, item in enumerate(plan.audio):
        if item.at >= duration:
            continue
        row = audio_media(item.media_id)
        length = min(item.duration, row['duration'] - item.offset, duration - item.at)
        if length <= .05:
            continue
        args += ['-ss', f'{item.offset:.3f}', '-t', f'{length:.3f}', '-i', safe_path(row['path'])]
        chain = f'[{next_input}:a]asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,volume={item.volume}'
        if item.kind != 'voice' and spans:
            chain += f",volume='{duck_expression(spans, item.at)}':eval=frame"
        if item.fade_in:
            chain += f',afade=t=in:d={min(item.fade_in, length):.3f}'
        if item.fade_out:
            fade = min(item.fade_out, length)
            chain += f',afade=t=out:st={length - fade:.3f}:d={fade:.3f}'
        chain += f',adelay={round(item.at * 1000)}:all=1[x{k}]'
        filters.append(chain)
        mix.append(f'[x{k}]')
        next_input += 1
    if sfx:
        args += ['-i', sfx]
        filters.append(f'[{next_input}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=duration={duration:.3f}[sfx]')
        mix.append('[sfx]')
        next_input += 1
    tail = 'loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,' if plan.normalize else ''
    if len(mix) > 1:
        filters.append(''.join(mix) + f'amix=inputs={len(mix)}:duration=first:dropout_transition=0:normalize=0,'
                       f'{tail}alimiter=limit=.97,atrim=duration={duration:.3f}[audio]')
    else:
        filters.append(f'[clips]{tail}alimiter=limit=.97,atrim=duration={duration:.3f}[audio]')
    if motion:
        args += ['-i', motion]
        filters.append(f'[{next_input}:v]setpts=PTS-STARTPTS,format=rgba[subs]')
        filters.append('[video][subs]overlay=0:0:eof_action=pass:format=auto,format=yuv420p[out]')
    elif plan.subtitles.enabled and words:
        concat = render_concat(words, plan.subtitles, width, height, duration, folder / 'captions', job_id)
        args += ['-f', 'concat', '-safe', '0', '-i', concat]
        filters.append(f'[{next_input}:v]fps={plan.fps},format=rgba[subs]')
        filters.append('[video][subs]overlay=0:0:eof_action=pass:format=auto,format=yuv420p[out]')
    else:
        filters.append('[video]format=yuv420p[out]')
    args += ['-filter_complex', ';\n'.join(filters), '-filter_complex_threads', '2', '-map', '[out]', '-map', '[audio]',
             '-c:a', 'aac', '-b:a', '192k', '-t', f'{duration:.3f}', '-r', str(plan.fps), '-movflags', '+faststart', '-pix_fmt', 'yuv420p']
    return args

def voice_spans(plan: MontagePlan, duration):
    """Timeline intervals where an AI voiceover plays (music ducks under them)."""
    if not plan.duck:
        return []
    return [(item.at, min(item.at + item.duration, duration)) for item in plan.audio
            if item.kind == 'voice' and item.at < duration and item.volume > 0]

def duck_expression(spans, at):
    """FFmpeg volume expression on the track's local clock: 1 outside speech, DUCK_LEVEL inside, linear ramps."""
    r = DUCK_RAMP
    parts = [f'clip((t-{start - at - r:.3f})/{r},0,1)*clip(({end - at + r:.3f}-t)/{r},0,1)' for start, end in spans]
    inside = parts[0]
    for part in parts[1:]:
        inside = f'max({inside},{part})'
    return f'1-{1 - DUCK_LEVEL:.2f}*{inside}'

def render_project(job, ffmpeg_sem, whisper_sem):
    from .metadata import output_options, audit, clean_encoded_output
    from .render import quality_check
    jid = job['id']
    payload = json.loads(job['payload'])
    plan = MontagePlan.model_validate(payload['plan'])
    if not plan.clips:
        raise ValueError('Добавьте хотя бы один клип')
    validate_media(plan)
    duration = plan.duration()
    width, height = VIDEO_SIZES[plan.format]
    check_space(int(duration * 4_000_000), db.settings()['min_free_mb'])
    transcribe_all(plan, jid, ffmpeg_sem, whisper_sem, base=2, span=28)
    model = whisper_model()
    words = timeline_words(plan, model) if plan.subtitles.enabled else []
    folder = DATA / 'temp' / jid
    folder.mkdir(parents=True, exist_ok=True)
    output = DATA / 'renders' / f'montage-{payload["project_id"]}-r{payload["revision"]}-{jid[:8]}.mp4'
    motion = sfx = None
    try:
        check_job(jid)
        db.job_update(jid, stage='Подготовка кадров и субтитров', progress=32)
        if plan.subtitles.enabled and words and plan.subtitles.mode == 'motion':
            motion, sfx = motion_layer(plan, words, folder, jid)
        args = build_command(plan, words, folder, jid, motion=motion and motion['video'], sfx=sfx)
        db.job_update(jid, stage='Rendering', progress=72 if motion else 40)
        db.log(jid, f'Montage {len(plan.clips)} clips, {len(plan.audio)} audio items, {duration:.2f}s, {width}×{height}')
        quality = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', str(plan.quality), '-threads', '2']
        with ffmpeg_sem:
            check_job(jid)
            try:
                run(args + ['-c:v', 'h264_videotoolbox', '-b:v', '10M' if plan.format == '16:9' else '8M', '-allow_sw', '0',
                            *output_options(), output], jid)
                encoder = 'h264_videotoolbox'
            except RuntimeError:
                db.log(jid, 'VideoToolbox unavailable; using libx264')
                run(args + quality + [*output_options(), output], jid)
                encoder = 'libx264'
        db.job_update(jid, stage='Quality check', progress=88)
        clean_encoded_output(output,jid)
        qc = quality_check(output, duration, width, height, plan.fps, True, jid)
        qc.update(audit(probe(output)['raw']))
        if not qc['metadata_clean']:
            raise ValueError('Выходной MP4 содержит непредусмотренные метаданные')
        qc.update({'encoder': encoder, 'word_count': len(words), 'clips': len(plan.clips), 'audio_items': len(plan.audio)})
        if motion:
            qc.update({'subtitle_engine': 'Motion 3D (three.js, app window) + FFmpeg overlay', 'motion_frames': motion['frames'],
                       'motion_style': plan.subtitles.motion.style, 'sfx_events': len(motion['events']) if sfx else 0})
        if words:
            srt(words, plan.subtitles, output.with_suffix('.srt'))
        check_job(jid)
        relative = str(output.relative_to(DATA))
        db.execute('UPDATE montage_projects SET render_path=?,render_revision=? WHERE id=?',
                   (relative, payload['revision'], payload['project_id']))
        checkpoints = json.loads(db.one('SELECT checkpoints FROM jobs WHERE id=?', (jid,))['checkpoints'])
        db.job_update(jid, checkpoints=db.dump({**checkpoints, 'output_path': relative, 'qc': qc}))
        db.log(jid, 'QC passed: full decode, geometry, duration, FPS, audio timeline')
    except BaseException:
        output.unlink(missing_ok=True)
        output.with_suffix('.srt').unlink(missing_ok=True)
        raise
    finally:
        shutil.rmtree(folder, ignore_errors=True)

def motion_spec(plan: MontagePlan, words):
    """Everything the browser engine needs to draw the layer; it is also the cache key."""
    from .motion import ENGINE, face_track
    width, height = VIDEO_SIZES[plan.format]
    settings = plan.subtitles.motion
    faces = face_track(plan.format, plan.fit, plan.clips, resolve) if settings.avoid_faces else []
    return {'engine': ENGINE, 'width': width, 'height': height, 'fps': plan.fps, 'format': plan.format,
            'duration': round(plan.duration(), 3), 'style': plan.subtitles.model_dump(),
            'words': [{'word': w['word'], 'start': round(w['start'], 3), 'end': round(w['end'], 3), 'clip': w.get('clip', -1)} for w in words],
            'faces': faces}

def motion_layer(plan: MontagePlan, words, folder, jid):
    """Motion 3D layer (drawn by the app window) and its sound effects track."""
    from .motion import ensure_overlay, render_sfx_track
    db.job_update(jid, stage='Motion 3D · ищу лица в кадре', progress=33)
    spec = motion_spec(plan, words)
    last = [0.0]

    def progress(state, frames, total):
        if time.time() - last[0] < .7:
            return
        last[0] = time.time()
        stage = (f'Motion 3D · кадр {frames} из {total}' if state == 'rendering'
                 else 'Motion 3D · жду окно приложения' if state == 'pending' else 'Motion 3D · подготовка 3D-сцены')
        db.job_update(jid, stage=stage, progress=34 + 36 * frames / max(1, total))
    db.log(jid, f'Motion 3D layer: {plan.subtitles.motion.style}, {len(words)} words, {plan.fps} fps')
    overlay = ensure_overlay(spec, jid, progress)
    settings = plan.subtitles.motion.sfx
    events = [e for e in overlay['events'] if e['gain'] > 0] if settings.enabled and settings.volume > 0 else []
    sfx = render_sfx_track(events, plan.duration(), folder / 'motion-sfx.wav') if events else None
    return overlay, sfx

def recognise_project(job, ffmpeg_sem, whisper_sem):
    payload = json.loads(job['payload'])
    plan = MontagePlan.model_validate(payload['plan'])
    plan.subtitles.enabled = True
    validate_media(plan)
    transcribe_all(plan, job['id'], ffmpeg_sem, whisper_sem, base=5, span=90)

def music_limits():
    from .audio_replacement import music_stats
    settings = db.settings()
    stats = music_stats()
    queued = [json.loads(j['payload']) for j in db.rows("SELECT payload FROM jobs WHERE kind='montage_music' AND status IN ('Queued','Running','Paused')")]
    return {'requests_left': max(0, settings['music_request_limit'] - stats['requests'] - len(queued)),
            'seconds_left': max(0, settings['music_seconds_limit'] - stats['seconds'] - sum(q.get('duration', 0) for q in queued)),
            'model': settings['music_model']}

def music_preflight(duration):
    from .config import secret
    if not secret('elevenlabs'):
        raise ValueError('Добавьте ключ ElevenLabs в Настройки → Озвучка')
    if duration < 3:
        raise ValueError('Монтаж короче 3 секунд: Eleven Music создаёт дорожки от 3 секунд')
    limits = music_limits()
    if limits['requests_left'] < 1:
        raise ValueError('Исчерпан лимит запросов Eleven Music. Увеличьте его в Настройки → Озвучка → Eleven Music.')
    if limits['seconds_left'] < duration:
        raise ValueError(f'Нужно {math.ceil(duration)} с музыки, осталось {math.floor(limits["seconds_left"])} с лимита. '
                         'Увеличьте лимит в Настройки → Озвучка → Eleven Music.')

def generate_project_music(job):
    """Paid Eleven Music request → audio file in the montage library → background track in the project."""
    from .audio_replacement import compose_music
    jid = job['id']
    payload = json.loads(job['payload'])
    settings = db.settings()
    duration = payload['duration']
    request = {'prompt': payload['prompt'], 'music_length_ms': max(3000, math.ceil(duration * 1000)),
               'model_id': settings['music_model'], 'force_instrumental': True}
    # The nonce makes every click a new variation, while a retried job reuses its own paid result.
    digest = hashlib.sha256(db.dump(['montage-music-v1', payload['nonce'], request]).encode()).hexdigest()
    db.job_update(jid, stage='ElevenLabs сочиняет музыку', progress=15)
    path, record = compose_music(request, digest, settings, duration, jid)
    check_job(jid)
    db.job_update(jid, stage='Добавляю дорожку в монтаж', progress=90)
    copy = DATA / 'temp' / f'{jid}-music.mp3'
    shutil.copy2(path, copy)
    try:
        media = register_media(copy, f'AI-музыка · {payload["label"]}.mp3')
    finally:
        copy.unlink(missing_ok=True)
    item = {'id': 'ai' + jid[:12], 'kind': 'music', 'label': payload['label'], 'media_id': media['id'],
            'at': 0, 'offset': 0, 'volume': .35, 'fade_in': 0}
    with db.WRITE_LOCK:
        row = db.one('SELECT * FROM montage_projects WHERE id=?', (payload['project_id'],))
        if row:
            plan = MontagePlan.model_validate_json(row['data'])
            length = min(media['duration'], max(plan.duration(), .5))
            previous = next((a for a in plan.audio if a.kind == 'music'), None)
            others = [a for a in plan.audio if a.kind != 'music']
            lane = previous.lane if previous else free_lane(others, 0, length, plan.audio_lanes)
            track = AudioItem(**item, duration=round(length, 3), fade_out=round(min(2, length / 4), 2), lane=lane)
            # One AI background at a time: a new variation replaces the previous one (older ones stay in «Варианты»).
            plan.audio = others + [track]
            plan.audio_lanes = max(plan.audio_lanes, lane + 1)
            db.execute('UPDATE montage_projects SET data=?,revision=revision+1,updated_at=? WHERE id=?',
                       (plan.model_dump_json(), time.time(), row['id']))
    checkpoints = json.loads(db.one('SELECT checkpoints FROM jobs WHERE id=?', (jid,))['checkpoints'])
    db.job_update(jid, checkpoints=db.dump({**checkpoints, 'media_id': media['id'], 'label': payload['label'],
                                           'duration': media['duration'], 'song_id': record.get('song_id')}))
    db.log(jid, f'Eleven Music {record.get("model")}: {media["duration"]:.1f}s added to montage')

def free_lane(items, start, end, lanes):
    """First layer with nothing playing in [start, end); a new layer below the others when all are busy."""
    for lane in range(MAX_LANES):
        if not any(a.lane == lane and a.at < end and start < a.at + a.duration for a in items):
            return lane
    return min(lanes, MAX_LANES - 1)

def music_variants(pid):
    result = []
    for job in db.rows("SELECT id,checkpoints,created_at FROM jobs WHERE kind='montage_music' AND status='Completed' AND payload LIKE ? "
                       'ORDER BY created_at DESC LIMIT 12', (f'%"project_id": "{pid}"%',)):
        data = json.loads(job['checkpoints'])
        row = db.one('SELECT * FROM montage_media WHERE id=?', (data.get('media_id'),))
        if row:
            result.append({**media_json(row), 'label': data.get('label', ''), 'created_at': job['created_at'], 'job_id': job['id']})
    return result

def active_job(pid, kind):
    for job in db.rows("SELECT id,payload,status,stage,progress FROM jobs WHERE kind=? AND status IN ('Queued','Running','Paused')", (kind,)):
        if json.loads(job['payload']).get('project_id') == pid:
            return job
    return None

def enqueue(kind, pid, title, payload):
    with db.WRITE_LOCK:
        existing = active_job(pid, kind)
        if existing:
            return existing['id']
        jid, now = db.uid(), time.time()
        db.execute('INSERT INTO jobs(id,source_id,clip_id,kind,status,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
                   (jid, None, None, kind, 'Queued', db.dump({**payload, 'project_id': pid, 'title': title}), now, now))
        return jid

# ---------------------------------------------------------------- API

router = APIRouter(prefix='/api/montage')

def render_signature(plan: dict):
    """What the MP4 depends on: timeline layout (audio layers) is left out, values are compared to 1/100 s."""
    def clean(value, key=''):
        if isinstance(value, dict):
            return {k: clean(v, k) for k, v in value.items() if k not in ('lane', 'audio_lanes')}
        if isinstance(value, list):
            return [clean(v) for v in value]
        if isinstance(value, float):
            return round(value, 2)
        return value
    return clean(MontagePlan.model_validate(plan).model_dump())

def render_is_stale(row, plan: MontagePlan):
    if not row['render_path']:
        return False
    if row['render_revision'] == row['revision']:
        return False
    job = db.one("SELECT payload FROM jobs WHERE kind='montage' AND status='Completed' AND payload LIKE ? ORDER BY created_at DESC LIMIT 1",
                 (f'%"project_id": "{row["id"]}"%',))
    if not job:
        return True
    rendered = json.loads(job['payload'])
    if rendered.get('revision') != row['render_revision']:
        return True
    try:
        return render_signature(rendered['plan']) != render_signature(plan.model_dump())
    except ValueError:
        return True

def project_json(row, detail=False):
    plan = MontagePlan.model_validate_json(row['data'])
    result = {'id': row['id'], 'title': row['title'], 'revision': row['revision'], 'updated_at': row['updated_at'],
              'created_at': row['created_at'], 'duration': plan.duration(), 'clip_count': len(plan.clips),
              'format': plan.format, 'video_url': f'/api/montage/projects/{row["id"]}/video' if row['render_path'] else None,
              'stale': render_is_stale(row, plan)}
    first = plan.clips[0] if plan.clips else None
    try:
        result['thumbnail_url'] = resolve(first.media_kind, first.media_id)['thumbnail_url'] if first else None
    except ValueError:
        result['thumbnail_url'] = None
    if detail:
        result['plan'] = plan.model_dump()
        media = {}
        for clip in plan.clips:
            try:
                info = resolve(clip.media_kind, clip.media_id)
                media[clip.id] = {k: info[k] for k in ('title', 'duration', 'width', 'height', 'has_audio', 'media_url', 'thumbnail_url')}
            except ValueError as error:
                media[clip.id] = {'error': str(error)}
        for item in plan.audio:
            audio = db.one('SELECT * FROM montage_media WHERE id=?', (item.media_id,))
            media[item.id] = {**media_json(audio), 'title': audio['name']} if audio else {'error': 'Аудиофайл не найден'}
        result['media'] = media
        model = whisper_model()
        words = {}
        for clip in plan.clips:
            try:
                words[clip.id] = clip_words(plan, clip, model)
            except ValueError:
                words[clip.id] = None
        result['words'] = words
        result['voice_words'] = {a.media_id: voice_media_words(a.media_id) for a in voice_items(plan)}
        text = last_voice_text(row, plan)
        result['last_voice'] = {'text': text} if text else None
        result['jobs'] = {kind: active_job(row['id'], kind) for kind in ('montage', 'montage_words', 'montage_music')}
        result['music_variants'] = music_variants(row['id'])
        last = db.one("SELECT id,status,error,checkpoints FROM jobs WHERE kind='montage' AND payload LIKE ? ORDER BY created_at DESC LIMIT 1",
                      (f'%"project_id": "{row["id"]}"%',))
        result['last_render'] = {'id': last['id'], 'status': last['status'], 'error': last['error'],
                                 'qc': json.loads(last['checkpoints']).get('qc')} if last else None
    return result

@router.get('/templates')
def templates():
    return template_list()

@router.get('/projects')
def list_projects():
    return [project_json(r) for r in db.rows('SELECT * FROM montage_projects ORDER BY updated_at DESC')]

@router.post('/projects')
def create_project(payload: ProjectCreate):
    pid, now = db.uid(), time.time()
    db.execute('INSERT INTO montage_projects(id,title,data,created_at,updated_at) VALUES(?,?,?,?,?)',
               (pid, payload.title.strip(), MontagePlan().model_dump_json(), now, now))
    return project_json(project_or_404(pid), True)

@router.get('/projects/{pid}')
def get_project(pid: str):
    return project_json(project_or_404(pid), True)

@router.put('/projects/{pid}')
def save_project(pid: str, payload: ProjectSave):
    row = project_or_404(pid)
    if payload.revision is not None and payload.revision != row['revision']:
        # Something else (an AI music job) changed the project: the editor merges and saves again.
        raise HTTPException(409, 'revision-conflict')
    validate_media(payload.plan)
    data = payload.plan.model_dump_json()
    if data != row['data'] or payload.title.strip() != row['title']:
        db.execute('UPDATE montage_projects SET title=?,data=?,revision=revision+1,updated_at=? WHERE id=?',
                   (payload.title.strip(), data, time.time(), pid))
    return project_json(project_or_404(pid), True)

@router.delete('/projects/{pid}')
def delete_project(pid: str):
    project_or_404(pid)
    if any(active_job(pid, kind) for kind in ('montage', 'montage_words', 'montage_music')):
        raise ValueError('Сначала отмените задачи этого монтажа в очереди')
    db.execute('DELETE FROM voice_takes WHERE project_id=?', (pid,))
    db.execute('DELETE FROM montage_projects WHERE id=?', (pid,))
    return {'deleted': True, 'renders_preserved': True}

@router.post('/projects/{pid}/render')
def render_endpoint(pid: str):
    row = project_or_404(pid)
    plan = MontagePlan.model_validate_json(row['data'])
    if not plan.clips:
        raise ValueError('Добавьте хотя бы один клип')
    validate_media(plan)
    return {'job_id': enqueue('montage', pid, row['title'], {'plan': plan.model_dump(), 'revision': row['revision']})}

@router.post('/projects/{pid}/recognize')
def recognize_endpoint(pid: str):
    row = project_or_404(pid)
    plan = MontagePlan.model_validate_json(row['data'])
    plan.subtitles.enabled = True
    if not missing_words(plan, whisper_model()) and not missing_voice(plan):
        return {'job_id': None, 'ready': True}
    return {'job_id': enqueue('montage_words', pid, row['title'], {'plan': plan.model_dump(), 'revision': row['revision']}), 'ready': False}

@router.get('/music-options')
def music_options():
    from .config import secret
    return {'styles': [{'id': k, 'label': v[0]} for k, v in MUSIC_STYLES.items()],
            'tempos': [{'id': k, 'label': v[0]} for k, v in TEMPOS.items()],
            'key_connected': bool(secret('elevenlabs')), 'terms_url': 'https://elevenlabs.io/music-terms', **music_limits()}

@router.post('/projects/{pid}/music')
def music_endpoint(pid: str, request: MusicRequest):
    row = project_or_404(pid)
    plan = MontagePlan.model_validate_json(row['data'])
    if not plan.clips:
        raise ValueError('Сначала добавьте клипы: длина музыки считается по всему монтажу')
    existing = active_job(pid, 'montage_music')
    if existing:
        return {'job_id': existing['id']}
    duration = round(plan.duration(), 3)
    music_preflight(duration)
    label = MUSIC_STYLES[request.style][0] if request.style != 'custom' else ' '.join(request.notes.split())[:40]
    payload = {'prompt': music_prompt(request, duration), 'duration': duration, 'label': label, 'style': request.style,
               'tempo': request.tempo, 'notes': request.notes.strip(), 'nonce': db.uid()}
    return {'job_id': enqueue('montage_music', pid, row['title'], payload)}

@router.post('/projects/{pid}/voice')
def voice_endpoint(pid: str, request: VoiceRequest):
    """Paid ElevenLabs text-to-speech → audio in the montage library. The editor places the track itself."""
    from .integrations import voice_preview
    from .config import secret
    project_or_404(pid)
    if not secret('elevenlabs'):
        raise ValueError('Добавьте ключ ElevenLabs в Настройки → Озвучка')
    record = voice_preview(request.text, db.settings(), limit=VOICE_CHARS, voice_id=request.voice_id,
                           model=request.model_id or None, voice_settings=request.voice_settings(),
                           nonce=db.uid() if request.fresh else None)
    source = DATA / 'previews' / 'voices' / (record['url'].rsplit('/', 1)[-1] + '.mp3')
    copy = DATA / 'temp' / f'{db.uid()}-voice.mp3'
    shutil.copy2(source, copy)
    label = ' '.join(request.voice_name.split())[:60] or request.voice_id
    try:
        media = register_media(copy, f'AI-озвучка · {label}.mp3')
    finally:
        copy.unlink(missing_ok=True)
    alignment = record.get('alignment') or {}
    if alignment.get('characters'):
        from .audio_replacement import alignment_words
        store_voice_words(media['id'], alignment_words(alignment, 0, 1))
    words = voice_media_words(media['id'])
    text = request.text.strip()
    db.execute('UPDATE montage_projects SET last_voice_text=? WHERE id=?', (text, pid))
    from .voice_takes import record_take
    take = record_take(pid, media['id'], 'elevenlabs', label, text)
    return {'media': {**media, 'title': media['name']}, 'label': label, 'cached': record.get('cached', False),
            'characters': len(text), 'words': words, 'take_id': take['id']}

@router.get('/voice-models')
def voice_models_endpoint():
    from .integrations import voice_models, VOICE_TAGS
    settings = db.settings()
    return {'models': voice_models(settings), 'default': settings['elevenlabs_model'], 'tags': list(VOICE_TAGS)}

@router.get('/projects/{pid}/video')
def project_video(pid: str, download: bool = False, format: str = 'mp4'):
    row = project_or_404(pid)
    if not row['render_path']:
        raise HTTPException(404, 'Видео ещё не создано')
    if format not in ('mp4', 'srt'):
        raise ValueError('Invalid export format')
    path = safe_path(row['render_path']).with_suffix('.' + format)
    if not path.exists():
        raise HTTPException(404, 'Файл не найден')
    safe_title = ''.join(ch for ch in row['title'] if ch.isalnum() or ch in ' -_').strip()[:60] or 'montage'
    return FileResponse(path, filename=f'{safe_title}.{format}' if download else None,
                        media_type='video/mp4' if format == 'mp4' else 'text/plain; charset=utf-8')

@router.get('/media')
def list_media(kind: str = 'video'):
    if kind not in ('video', 'audio'):
        raise ValueError('kind must be video or audio')
    return [media_json(r) for r in db.rows('SELECT * FROM montage_media WHERE kind=? ORDER BY created_at DESC LIMIT 200', (kind,))]

@router.post('/media')
async def upload_media(files: list[UploadFile] = File(...), confirmed: bool = Form(False)):
    if not confirmed:
        raise ValueError('Подтвердите, что у вас есть права на загружаемые файлы')
    if len(files) > 40:
        raise ValueError('Не больше 40 файлов за раз')
    limit = db.settings()['max_upload_mb'] * 1024 ** 2
    result = []
    for uploaded in files:
        suffix = Path(uploaded.filename or '').suffix.lower()
        temp = DATA / 'temp' / f'{db.uid()}{suffix}'
        try:
            if suffix not in VIDEO_EXT and suffix not in AUDIO_EXT:
                raise ValueError('Неподдерживаемый формат файла')
            size = 0
            with temp.open('wb') as out:
                while chunk := await uploaded.read(1024 ** 2):
                    size += len(chunk)
                    if size > limit:
                        raise ValueError('Файл превышает лимит загрузки')
                    check_space(len(chunk), db.settings()['min_free_mb'])
                    out.write(chunk)
            result.append(await asyncio.to_thread(register_media, temp, uploaded.filename or f'file{suffix}'))
        except (ValueError, RuntimeError, OSError) as error:
            result.append({'name': uploaded.filename, 'error': redact(str(error))})
        finally:
            temp.unlink(missing_ok=True)
            await uploaded.close()
    return result

def media_or_404(mid):
    row = db.one('SELECT * FROM montage_media WHERE id=?', (mid,))
    if not row:
        raise HTTPException(404, 'Файл не найден')
    return row

@router.get('/media/{mid}/file')
def media_file(mid: str):
    row = media_or_404(mid)
    path = safe_path(row['path'])
    if not path.exists():
        raise HTTPException(404, 'Файл удалён с диска')
    import mimetypes
    return FileResponse(path, media_type=mimetypes.guess_type(path.name)[0] or 'application/octet-stream')

@router.get('/media/{mid}/thumbnail')
def media_thumbnail(mid: str):
    row = media_or_404(mid)
    if not row['thumbnail']:
        raise HTTPException(404, 'Нет превью')
    return FileResponse(safe_path(row['thumbnail']))

@router.get('/caption-preview')
def caption_preview(style: str, format: str = '9:16', crop: bool = False):
    if format not in VIDEO_SIZES or len(style) > 2000:
        raise ValueError('Invalid preview request')
    parsed = CaptionStyle.model_validate_json(style)
    width, height = VIDEO_SIZES[format]
    key = preview_key(parsed, width, height, crop)
    path = PREVIEW_DIR / f'{key}.png'
    if not path.exists():
        data = preview_png(parsed, width, height, crop=crop)
        if not crop:
            # Full-frame overlay for the player: rendered at output size, served at half size.
            import io
            from PIL import Image
            image = Image.open(io.BytesIO(data)).resize((width // 2, height // 2), Image.Resampling.LANCZOS)
            buffer = io.BytesIO()
            image.save(buffer, format='PNG', optimize=True)
            data = buffer.getvalue()
        pending = path.with_suffix('.tmp')
        pending.write_bytes(data)
        pending.replace(path)
    return Response(path.read_bytes(), media_type='image/png', headers={'Cache-Control': 'max-age=86400'})
