import json
import threading
import time

import pytest

from backend import db
from backend.config import DATA, FFMPEG
from backend.media import run, probe


@pytest.fixture(autouse=True)
def keep_montage_folders_clean():
    """Tests use an isolated SQLite but the real data/ tree: remove every file they add."""
    from backend.montage import MEDIA_DIR, WORDS_DIR, PREVIEW_DIR
    folders = (MEDIA_DIR, WORDS_DIR, PREVIEW_DIR, DATA / 'renders')
    before = {p for folder in folders for p in folder.iterdir()}
    yield
    for folder in folders:
        for path in folder.iterdir():
            if path not in before and path.is_file():
                path.unlink(missing_ok=True)


def make_video(path, size, seconds, audio=True, freq=440):
    args = [FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', f'testsrc2=size={size}:rate=30']
    if audio:
        args += ['-f', 'lavfi', '-i', f'sine=frequency={freq}:sample_rate=48000']
    args += ['-t', str(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']
    if audio:
        args += ['-c:a', 'aac', '-shortest']
    run(args + [path])
    return path


def upload(client, path, confirmed=True):
    with path.open('rb') as handle:
        response = client.post('/api/montage/media', data={'confirmed': 'true' if confirmed else 'false'},
                               files={'files': (path.name, handle, 'application/octet-stream')})
    return response


@pytest.fixture
def media(client, tmp_path):
    wide = make_video(tmp_path / 'wide.mp4', '640x360', 3)
    tall = make_video(tmp_path / 'tall.mov', '360x640', 2.5, audio=False)
    music = tmp_path / 'music.mp3'
    run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=44100',
         '-t', '6', '-c:a', 'libmp3lame', music])
    items = [upload(client, p).json()[0] for p in (wide, tall, music)]
    assert all('error' not in i for i in items), items
    return items


def run_job(kind, project, plan):
    from backend.montage import render_project, recognise_project
    jid = db.uid()
    now = time.time()
    payload = {'plan': plan, 'revision': project['revision'], 'project_id': project['id'], 'title': project['title']}
    db.execute('INSERT INTO jobs(id,source_id,clip_id,kind,status,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
               (jid, None, None, kind, 'Running', db.dump(payload), now, now))
    job = db.one('SELECT * FROM jobs WHERE id=?', (jid,))
    (render_project if kind == 'montage' else recognise_project)(job, threading.Semaphore(1), threading.Semaphore(1))
    db.job_update(jid, status='Completed', stage='Completed', progress=100)
    return db.one('SELECT * FROM jobs WHERE id=?', (jid,))


def test_upload_requires_rights_and_deduplicates(client, tmp_path):
    clip = make_video(tmp_path / 'a.mp4', '320x240', 1)
    assert upload(client, clip, confirmed=False).status_code == 400
    first = upload(client, clip).json()[0]
    second = upload(client, clip).json()[0]
    assert first['id'] == second['id'] and first['kind'] == 'video'
    bad = tmp_path / 'notes.txt'
    bad.write_text('hello')
    assert 'error' in upload(client, bad).json()[0]
    assert [m['id'] for m in client.get('/api/montage/media?kind=video').json()] == [first['id']]


@pytest.mark.parametrize('fmt,size,fit', [
    ('9:16', (1080, 1920), 'blur'), ('16:9', (1920, 1080), 'fit'),
    ('1:1', (1080, 1080), 'fill'), ('4:5', (1080, 1350), 'blur'),
])
def test_real_montage_render_with_trim_audio_and_captions(client, media, tmp_path, fmt, size, fit):
    wide, tall, music = media
    project = client.post('/api/montage/projects', json={'title': 'Тест монтажа'}).json()
    plan = {
        'format': fmt, 'fit': fit,
        'clips': [
            {'id': 'c1', 'media_kind': 'upload', 'media_id': wide['id'], 'start': .5, 'end': 2.5, 'volume': 1},
            {'id': 'c2', 'media_kind': 'upload', 'media_id': tall['id'], 'start': 0, 'end': 1.5, 'captions': False},
        ],
        'audio': [{'id': 'm1', 'media_id': music['id'], 'at': 1, 'offset': .5, 'duration': 10, 'volume': .5, 'fade_out': .5}],
        'subtitles': {'template': 'box', 'color': '#FFFFFF', 'accent': '#7C3AED', 'size': 70, 'uppercase': False,
                      'words': 3, 'outline': 0, 'position': .7},
        # Authored timing fixture: no Whisper in unit tests.
        'caption_edits': {'c1': [{'word': 'Привет', 'start': .6, 'end': 1.2}, {'word': 'монтаж!', 'start': 1.3, 'end': 2.0}]},
    }
    saved = client.put(f'/api/montage/projects/{project["id"]}', json={'title': 'Тест монтажа', 'plan': plan})
    assert saved.status_code == 200, saved.text
    saved = saved.json()
    assert saved['revision'] == 2 and abs(saved['duration'] - 3.5) < 1e-6
    assert saved['words']['c1'][0]['word'] == 'Привет'
    job = run_job('montage', saved, saved['plan'])
    qc = json.loads(job['checkpoints'])['qc']
    assert qc['passed'] and qc['full_decode'] and qc['metadata_clean']
    assert (qc['width'], qc['height']) == size
    assert abs(qc['duration'] - 3.5) < .1 and qc['word_count'] == 2
    detail = client.get(f'/api/montage/projects/{project["id"]}').json()
    assert detail['video_url'] and not detail['stale'] and detail['format'] == fmt
    output = DATA / json.loads(job['checkpoints'])['output_path']
    try:
        info = probe(output)
        assert info['has_audio']
        assert output.with_suffix('.srt').read_text(encoding='utf-8').count('-->') == 1
        # Caption plate (accent colour) is burned in while the first words are spoken.
        frame = tmp_path / 'frame.png'
        run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', '-ss', '0.3', '-i', output, '-frames:v', '1', '-update', '1', frame])
        from PIL import Image
        pixels = Image.open(frame).convert('RGB').get_flattened_data()
        assert sum(1 for r, g, b in pixels if abs(r - 124) < 30 and abs(g - 58) < 30 and b > 200) > 500
        # The silent second clip still has an audio track (music overlay continues over it).
        assert client.get(detail['video_url']).status_code == 200
        jobs = client.get('/api/jobs').json()
        assert any(j['source_name'].startswith('Монтаж') and j['output'] for j in jobs)
    finally:
        output.unlink(missing_ok=True)
        output.with_suffix('.srt').unlink(missing_ok=True)


def test_validation_rejects_bad_trim_and_duplicate_ids(client, media):
    wide, _, music = media
    project = client.post('/api/montage/projects', json={}).json()
    too_long = {'clips': [{'id': 'c1', 'media_kind': 'upload', 'media_id': wide['id'], 'start': 0, 'end': 9}]}
    response = client.put(f'/api/montage/projects/{project["id"]}', json={'title': 'x', 'plan': too_long})
    assert response.status_code == 400 and 'длительность' in response.json()['detail']
    duplicate = {'clips': [{'id': 'same', 'media_kind': 'upload', 'media_id': wide['id'], 'start': 0, 'end': 1}],
                 'audio': [{'id': 'same', 'media_id': music['id'], 'duration': 1}]}
    assert client.put(f'/api/montage/projects/{project["id"]}', json={'title': 'x', 'plan': duplicate}).status_code == 422
    assert client.post(f'/api/montage/projects/{project["id"]}/render').status_code == 400


def test_library_fragment_uses_source_transcript(client, source, transcript):
    from backend.montage import MontagePlan, timeline_words, whisper_model
    db.execute('INSERT INTO transcripts VALUES(?,?,?,?,?,?)', (source['id'], 'test', 'en', 'x', db.dump(transcript), time.time()))
    plan = MontagePlan.model_validate({'clips': [
        {'id': 'a', 'media_kind': 'source', 'media_id': source['id'], 'start': 0.3, 'end': 3.3},
        {'id': 'b', 'media_kind': 'source', 'media_id': source['id'], 'start': 4.3, 'end': 5.3}]})
    words = timeline_words(plan, whisper_model())
    assert words[0]['word'] == 'Why' and words[0]['start'] == 0
    second = [w for w in words if w['clip'] == 1]
    assert second and all(3.0 <= w['start'] < 4.0 for w in second)


def test_caption_preview_and_templates(client):
    templates = client.get('/api/montage/templates').json()
    assert [t['id'] for t in templates] == ['bold', 'box', 'single', 'clean', 'neon']
    for template in templates:
        style = json.dumps({'template': template['id'], **template['defaults']})
        response = client.get('/api/montage/caption-preview', params={'style': style, 'crop': 'true'})
        assert response.status_code == 200 and response.content[:4] == b'\x89PNG'
    from PIL import Image
    import io
    for fmt, size in [('16:9', (960, 540)), ('1:1', (540, 540)), ('4:5', (540, 675))]:
        overlay = client.get('/api/montage/caption-preview', params={'style': json.dumps({'template': 'bold'}), 'format': fmt})
        assert overlay.status_code == 200
        assert Image.open(io.BytesIO(overlay.content)).size == size


def test_project_reports_its_queued_render_with_audio_items(client, media):
    # Regression: an audio item must not shadow the project row when looking up jobs.
    wide, _, music = media
    project = client.post('/api/montage/projects', json={}).json()
    plan = {'clips': [{'id': 'c1', 'media_kind': 'upload', 'media_id': wide['id'], 'start': 0, 'end': 2}],
            'audio': [{'id': 'm1', 'media_id': music['id'], 'duration': 2}]}
    assert client.put(f'/api/montage/projects/{project["id"]}', json={'title': 'x', 'plan': plan}).status_code == 200
    job_id = client.post(f'/api/montage/projects/{project["id"]}/render').json()['job_id']
    detail = client.get(f'/api/montage/projects/{project["id"]}').json()
    assert detail['jobs']['montage']['id'] == job_id
    assert detail['last_render']['id'] == job_id and detail['last_render']['status'] == 'Queued'
    assert client.post(f'/api/montage/projects/{project["id"]}/render').json()['job_id'] == job_id
    assert client.delete(f'/api/montage/projects/{project["id"]}').status_code == 400


@pytest.fixture
def fake_eleven(monkeypatch, tmp_path):
    """Eleven Music answered by a mock transport with a real MP3 of the requested length. No paid request is made."""
    import httpx
    from backend import audio_replacement as audio, config
    monkeypatch.setattr(audio, 'DATA', tmp_path)
    monkeypatch.setattr(audio, 'secret', lambda p: 'fixture-not-a-real-key')
    monkeypatch.setattr(config, 'secret', lambda p='gemini': 'fixture-not-a-real-key' if p == 'elevenlabs' else '')
    requests = []
    original = httpx.Client

    def handler(request):
        body = json.loads(request.content)
        requests.append({'url': str(request.url), 'key': request.headers.get('xi-api-key'), 'body': body})
        song = tmp_path / f'song-{len(requests)}.mp3'
        run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', f'sine=frequency={300 + 100 * len(requests)}:sample_rate=44100',
             '-t', str(body['music_length_ms'] / 1000), '-c:a', 'libmp3lame', song])
        return httpx.Response(200, content=song.read_bytes(), headers={'song-id': f'song-{len(requests)}'})

    monkeypatch.setattr(httpx, 'Client', lambda **kwargs: original(transport=httpx.MockTransport(handler), **kwargs))
    return requests


def run_music(client, pid, body):
    from backend.montage import generate_project_music
    response = client.post(f'/api/montage/projects/{pid}/music', json=body)
    assert response.status_code == 200, response.text
    jid = response.json()['job_id']
    db.execute("UPDATE jobs SET status='Running' WHERE id=?", (jid,))
    generate_project_music(db.one('SELECT * FROM jobs WHERE id=?', (jid,)))
    db.job_update(jid, status='Completed', stage='Completed', progress=100)
    return jid


def test_ai_music_covers_whole_montage_and_replaces_previous_variant(client, media, fake_eleven, tmp_path):
    wide, tall, _ = media
    project = client.post('/api/montage/projects', json={}).json()
    plan = {'clips': [{'id': 'c1', 'media_kind': 'upload', 'media_id': wide['id'], 'start': 0, 'end': 3},
                      {'id': 'c2', 'media_kind': 'upload', 'media_id': tall['id'], 'start': 0, 'end': 2.5}]}
    client.put(f'/api/montage/projects/{project["id"]}', json={'title': 'Мультик', 'plan': plan})
    assert client.post(f'/api/montage/projects/{project["id"]}/music', json={'style': 'kids'}).status_code == 422  # consent required
    assert client.post(f'/api/montage/projects/{project["id"]}/music', json={'style': 'custom', 'notes': '', 'consent': True}).status_code == 422
    options = client.get('/api/montage/music-options').json()
    assert options['key_connected'] and any(s['id'] == 'kids' for s in options['styles'])

    run_music(client, project['id'], {'style': 'kids', 'tempo': 'fast', 'notes': 'колокольчики, как в мультфильме', 'consent': True})
    sent = fake_eleven[0]
    assert sent['url'].startswith('https://api.elevenlabs.io/v1/music') and sent['key'] == 'fixture-not-a-real-key'
    assert sent['body']['music_length_ms'] == 5500 and sent['body']['force_instrumental'] is True
    assert 'cartoon' in sent['body']['prompt'] and '128 BPM' in sent['body']['prompt'] and 'колокольчики' in sent['body']['prompt']
    detail = client.get(f'/api/montage/projects/{project["id"]}').json()
    music = [a for a in detail['plan']['audio'] if a['kind'] == 'music']
    assert len(music) == 1 and music[0]['at'] == 0 and abs(music[0]['duration'] - 5.5) < .1 and music[0]['label'] == 'Детская / мультик'
    assert detail['media'][music[0]['id']]['media_url'] and len(detail['music_variants']) == 1
    assert detail['revision'] == 3

    # The editor still holds revision 2: its stale save must not silently drop the new track.
    stale = client.put(f'/api/montage/projects/{project["id"]}', json={'title': 'Мультик', 'plan': plan, 'revision': 2})
    assert stale.status_code == 409

    run_music(client, project['id'], {'style': 'custom', 'notes': 'тихий эмбиент с пианино', 'consent': True})
    detail = client.get(f'/api/montage/projects/{project["id"]}').json()
    music = [a for a in detail['plan']['audio'] if a['kind'] == 'music']
    assert len(music) == 1 and music[0]['label'] == 'тихий эмбиент с пианино'
    assert len(detail['music_variants']) == 2 and len(fake_eleven) == 2
    from backend.audio_replacement import music_stats
    assert music_stats()['requests'] == 2

    # The generated background renders like any other audio track.
    job = run_job('montage', detail, detail['plan'])
    qc = json.loads(job['checkpoints'])['qc']
    assert qc['passed'] and qc['audio_items'] == 1 and abs(qc['duration'] - 5.5) < .1


def test_ai_music_preflight_checks_key_and_limits(client, media, monkeypatch):
    from backend import config
    wide = media[0]
    project = client.post('/api/montage/projects', json={}).json()
    body = {'style': 'action', 'consent': True}
    assert 'клипы' in client.post(f'/api/montage/projects/{project["id"]}/music', json=body).json()['detail']
    plan = {'clips': [{'id': 'c1', 'media_kind': 'upload', 'media_id': wide['id'], 'start': 0, 'end': 3}]}
    client.put(f'/api/montage/projects/{project["id"]}', json={'title': 'x', 'plan': plan})
    monkeypatch.setattr(config, 'secret', lambda p='gemini': '')
    assert 'ключ ElevenLabs' in client.post(f'/api/montage/projects/{project["id"]}/music', json=body).json()['detail']
    monkeypatch.setattr(config, 'secret', lambda p='gemini': 'fixture')
    db.execute("UPDATE settings SET value='2' WHERE key='music_seconds_limit'")
    assert 'лимит' in client.post(f'/api/montage/projects/{project["id"]}/music', json=body).json()['detail']
    assert not db.one("SELECT id FROM jobs WHERE kind='montage_music'")


def test_ai_voiceover_becomes_media_and_ducks_music_in_render(client, media, monkeypatch):
    """The voiceover endpoint stores the ElevenLabs MP3 as montage audio; the render lowers music under it."""
    import hashlib
    from backend import config, integrations
    from backend.montage import build_command, MontagePlan, duck_expression
    wide, tall, music = media
    monkeypatch.setattr(config, 'secret', lambda p='gemini': 'fixture-not-a-real-key' if p == 'elevenlabs' else '')
    voices = DATA / 'previews' / 'voices'
    voices.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(b'voiceover-fixture').hexdigest()
    spoken = voices / f'{digest}.mp3'
    run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=44100',
         '-t', '2', '-c:a', 'libmp3lame', spoken])
    calls = []

    options = []

    def fake_tts(text, settings, limit=1200, voice_id=None, model=None, voice_settings=None, nonce=None):
        calls.append((text, voice_id, limit))
        options.append((model, voice_settings, nonce))
        return {'url': f'/api/integrations/voice/{digest}', 'duration': 2.0, 'cached': False}
    monkeypatch.setattr(integrations, 'voice_preview', fake_tts)
    try:
        project = client.post('/api/montage/projects', json={}).json()
        body = {'text': 'Hello there', 'voice_id': 'Backup_Voice-1', 'voice_name': 'Backup', 'consent': True}
        assert client.post(f'/api/montage/projects/{project["id"]}/voice', json={**body, 'consent': False}).status_code == 422
        assert client.post(f'/api/montage/projects/{project["id"]}/voice', json={**body, 'voice_id': '../x'}).status_code == 422
        result = client.post(f'/api/montage/projects/{project["id"]}/voice', json=body)
        assert result.status_code == 200, result.text
        voice = result.json()
        assert calls == [('Hello there', 'Backup_Voice-1', 5000)]
        assert options == [(None, None, None)]  # untouched sliders keep the voice's own ElevenLabs settings
        project_url = f'/api/montage/projects/{project["id"]}'
        assert client.get(project_url).json()['last_voice'] == {'text': body['text']}
        text = '[whispers] Тише…\n\nПроверьте 2026 год.'
        tuned = {**body, 'text': text, 'model_id': 'eleven_v3', 'speed': 1.15, 'stability': .3, 'style': .2, 'fresh': True}
        assert client.post(f'/api/montage/projects/{project["id"]}/voice', json={**tuned, 'speed': 1.5}).status_code == 422
        assert client.post(f'/api/montage/projects/{project["id"]}/voice', json={**tuned, 'model_id': 'Bad/Model'}).status_code == 422
        assert client.post(f'/api/montage/projects/{project["id"]}/voice', json=tuned).status_code == 200
        model_id, tuning, nonce = options[-1]
        assert model_id == 'eleven_v3' and nonce
        assert tuning == {'stability': .3, 'similarity_boost': .75, 'style': .2, 'use_speaker_boost': True, 'speed': 1.15}
        assert voice['label'] == 'Backup' and voice['media']['kind'] == 'audio' and abs(voice['media']['duration'] - 2) < .1
        takes = client.get(project_url + '/voice/takes').json()['takes']
        assert takes[0]['id'] == voice['take_id'] and takes[0]['provider'] == 'elevenlabs' and takes[0]['label'] == 'Backup'
        assert client.get(project_url).json()['revision'] == project['revision']
        audio_only = {'audio': [{'id': 'voice', 'kind': 'voice', 'media_id': voice['media']['id'],
                                 'duration': voice['media']['duration']}]}
        saved_voice = client.put(project_url, json={'title': 'Voice', 'plan': audio_only}).json()
        track, = saved_voice['plan']['audio']
        assert saved_voice['duration'] == 0 and track['duration'] == voice['media']['duration']
        assert track['offset'] == track['at'] == 0
        assert client.post('/api/montage/projects', json={}).json()['last_voice'] is None
        monkeypatch.setattr(config, 'secret', lambda p='gemini': '')
        assert client.post(project_url + '/voice', json={**tuned, 'text': 'Failed take'}).status_code == 400

        plan = {'clips': [{'id': 'c1', 'media_kind': 'upload', 'media_id': wide['id'], 'start': 0, 'end': 3},
                          {'id': 'c2', 'media_kind': 'upload', 'media_id': tall['id'], 'start': 0, 'end': 2}],
                'audio': [{'id': 'm1', 'kind': 'music', 'label': 'Fun', 'media_id': music['id'], 'duration': 5, 'volume': .5},
                          {'id': 'v1', 'kind': 'voice', 'label': 'Backup', 'media_id': voice['media']['id'], 'at': 1, 'duration': 2, 'volume': 1}],
                'subtitles': {'enabled': False}}
        saved = client.put(f'/api/montage/projects/{project["id"]}', json={'title': 'Voice', 'plan': plan})
        assert saved.status_code == 200, saved.text
        detail = saved.json()
        assert detail['media']['v1']['media_url'] and detail['plan']['duck'] is True
        spoken.unlink()
        assert client.get(project_url).json()['last_voice'] == {'text': text}

        model = MontagePlan.model_validate(detail['plan'])
        command = ' '.join(map(str, build_command(model, [], DATA / 'temp', None)))
        assert command.count(":eval=frame") == 1 and duck_expression([(1, 3)], 0) in command
        model.duck = False
        assert ':eval=frame' not in ' '.join(map(str, build_command(model, [], DATA / 'temp', None)))

        job = run_job('montage', detail, detail['plan'])
        qc = json.loads(job['checkpoints'])['qc']
        assert qc['passed'] and qc['audio_items'] == 2 and abs(qc['duration'] - 5) < .1
    finally:
        spoken.unlink(missing_ok=True)


def test_duck_expression_is_one_outside_and_low_inside_speech():
    from backend.montage import duck_expression, DUCK_LEVEL
    expression = duck_expression([(2, 4), (6, 7)], 1)
    clip = lambda v, lo, hi: min(hi, max(lo, v))
    value = lambda t: eval(expression.replace('clip', 'clip'), {'clip': clip, 'max': max, 't': t})
    assert value(0) == 1 and value(8) == 1
    assert abs(value(2) - DUCK_LEVEL) < 1e-9 and abs(value(5.5) - DUCK_LEVEL) < 1e-9
    assert DUCK_LEVEL < value(.85) < 1


def test_captions_follow_the_ai_voiceover_when_clips_are_silent(client, media, monkeypatch):
    """ElevenLabs timestamps become caption words on the timeline; no Whisper run, render burns them in."""
    import hashlib
    from backend import config, integrations
    from backend.montage import MontagePlan, timeline_words, missing_words, voice_words_path
    wide, tall, _ = media
    monkeypatch.setattr(config, 'secret', lambda p='gemini': 'fixture-not-a-real-key' if p == 'elevenlabs' else '')
    voices = DATA / 'previews' / 'voices'
    voices.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(b'voice-captions-fixture').hexdigest()
    spoken = voices / f'{digest}.mp3'
    run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100',
         '-t', '3', '-c:a', 'libmp3lame', spoken])
    text = 'Hello big world'
    alignment = {'characters': list(text),
                 'character_start_times_seconds': [i * .2 for i in range(len(text))],
                 'character_end_times_seconds': [i * .2 + .15 for i in range(len(text))]}
    monkeypatch.setattr(integrations, 'voice_preview', lambda *a, **k: {'url': f'/api/integrations/voice/{digest}', 'duration': 3.0,
                                                                         'alignment': alignment, 'cached': False})
    created = []
    try:
        project = client.post('/api/montage/projects', json={}).json()
        voice = client.post(f'/api/montage/projects/{project["id"]}/voice',
                            json={'text': text, 'voice_id': 'Voice1', 'voice_name': 'Adam', 'consent': True}).json()
        mid = voice['media']['id']
        created.append(voice_words_path(mid))
        assert [w['word'] for w in voice['words']] == ['Hello', 'big', 'world']
        plan = {'clips': [{'id': 'c1', 'media_kind': 'upload', 'media_id': wide['id'], 'start': 0, 'end': 3, 'muted': True},
                          {'id': 'c2', 'media_kind': 'upload', 'media_id': tall['id'], 'start': 0, 'end': 2.5}],
                'audio': [{'id': 'v1', 'kind': 'voice', 'label': 'Adam', 'media_id': mid, 'at': 1, 'offset': 0, 'duration': 3}],
                'caption_source': 'voice', 'subtitles': {'enabled': True}}
        detail = client.put(f'/api/montage/projects/{project["id"]}', json={'title': 'Voice captions', 'plan': plan}).json()
        assert detail['voice_words'][mid][0]['word'] == 'Hello'
        model = MontagePlan.model_validate(detail['plan'])
        words = timeline_words(model, 'unused')
        assert [w['word'] for w in words] == ['Hello', 'big', 'world']
        assert abs(words[0]['start'] - 1.0) < 1e-6 and abs(words[1]['start'] - 2.2) < 1e-6   # shifted by the track start
        assert missing_words(model, 'unused') == []                                           # clips need no Whisper
        assert client.post(f'/api/montage/projects/{project["id"]}/recognize').json()['ready'] is True

        # Manual corrections win; trimming the track drops words outside it; muted-caption clips stay clean.
        model.voice_edits = {mid: [{'word': 'Привет', 'start': 0, 'end': .9}, {'word': 'мир', 'start': 2, 'end': 2.9}]}
        model.audio[0].duration = 1.5
        assert [w['word'] for w in timeline_words(model, 'unused')] == ['Привет']
        # The voiceover runs over every clip: the per-clip switch is only for the clips' own speech.
        model.clips[0].captions = False
        assert [w['word'] for w in timeline_words(model, 'unused')] == ['Привет']

        # A voiceover made before this feature is matched with the TTS cache by its content.
        voice_words_path(mid).unlink()
        (voices / f'{digest}.json').write_text(json.dumps({'alignment': alignment}))
        created.append(voices / f'{digest}.json')
        db.execute('UPDATE montage_projects SET last_voice_text=NULL WHERE id=?', (project['id'],))
        legacy = client.get(f'/api/montage/projects/{project["id"]}').json()
        assert legacy['last_voice'] == {'text': text}
        model = MontagePlan.model_validate(detail['plan'])
        assert [w['word'] for w in timeline_words(model, 'unused')] == ['Hello', 'big', 'world']

        # The clips' own speech is used again when the source is switched back.
        model.caption_source = 'clips'
        assert missing_words(model, 'unused')

        job = run_job('montage', detail, detail['plan'])
        qc = json.loads(job['checkpoints'])['qc']
        assert qc['passed'] and qc['word_count'] == 3
    finally:
        spoken.unlink(missing_ok=True)
        for path in created:
            path.unlink(missing_ok=True)


def test_audio_layers_are_saved_and_new_music_takes_a_free_layer(client, media):
    from backend.montage import AudioItem, free_lane, MontagePlan
    wide, _, music = media
    voice = AudioItem(id='v', kind='voice', media_id=music['id'], at=0, duration=4, lane=0)
    assert free_lane([voice], 1, 3, 1) == 1 and free_lane([voice], 4, 6, 1) == 0
    project = client.post('/api/montage/projects', json={}).json()
    plan = {'clips': [{'id': 'c1', 'media_kind': 'upload', 'media_id': wide['id'], 'start': 0, 'end': 3}],
            'audio': [{'id': 'v1', 'kind': 'voice', 'media_id': music['id'], 'duration': 3, 'lane': 0},
                      {'id': 'f1', 'media_id': music['id'], 'duration': 3, 'volume': .2, 'lane': 2}],
            'audio_lanes': 3}
    saved = client.put(f'/api/montage/projects/{project["id"]}', json={'title': 'Layers', 'plan': plan})
    assert saved.status_code == 200 and saved.json()['plan']['audio'][1]['lane'] == 2 and saved.json()['plan']['audio_lanes'] == 3
    bad = {**plan, 'audio': [{'id': 'f1', 'media_id': music['id'], 'duration': 3, 'lane': 99}]}
    assert client.put(f'/api/montage/projects/{project["id"]}', json={'title': 'Layers', 'plan': bad}).status_code == 422
    # Old plans without layers still load.
    assert MontagePlan.model_validate({'audio': [{'id': 'a', 'media_id': music['id'], 'duration': 1}]}).audio[0].lane == 0


def test_layer_changes_do_not_make_the_finished_video_stale(client, media):
    wide, _, music = media
    project = client.post('/api/montage/projects', json={}).json()
    plan = {'clips': [{'id': 'c1', 'media_kind': 'upload', 'media_id': wide['id'], 'start': 0, 'end': 2.5}],
            'audio': [{'id': 'm1', 'media_id': music['id'], 'duration': 2}], 'subtitles': {'enabled': False}}
    detail = client.put(f'/api/montage/projects/{project["id"]}', json={'title': 'Stale', 'plan': plan}).json()
    run_job('montage', detail, detail['plan'])
    url = f'/api/montage/projects/{project["id"]}'
    assert client.get(url).json()['stale'] is False
    moved = {**plan, 'audio': [{**plan['audio'][0], 'lane': 2}], 'audio_lanes': 3}
    assert client.put(url, json={'title': 'Stale', 'plan': moved}).json()['stale'] is False   # layout only
    trimmed = {**moved, 'clips': [{**plan['clips'][0], 'start': .5}]}
    assert client.put(url, json={'title': 'Stale', 'plan': trimmed}).json()['stale'] is True  # real edit


def test_voice_tags_never_reach_captions():
    """[excited] / <break> are directions for the voice: no caption words, but spoken words keep exact timing."""
    from backend.audio_replacement import alignment_words
    text = '[excited] Hi there! <break time="0.5s" /> Bye'
    chars = list(text)
    starts = [i * .1 for i in range(len(chars))]
    words = alignment_words({'characters': chars, 'character_start_times_seconds': starts,
                             'character_end_times_seconds': [t + .1 for t in starts]})
    assert [w['word'] for w in words] == ['Hi', 'there!', 'Bye']
    assert words[0]['start'] == starts[text.index('Hi')] and abs(words[-1]['end'] - (starts[-1] + .1)) < 1e-9


def test_voice_settings_and_takes_reach_elevenlabs(isolated_db, monkeypatch):
    """Tuned settings go to ElevenLabs for that request only; a nonce makes a new take instead of the cached one."""
    import base64
    from backend import integrations
    sent = []
    sample = DATA / 'temp' / 'tts-fixture.mp3'
    sample.parent.mkdir(parents=True, exist_ok=True)
    run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:sample_rate=44100',
         '-t', '1', '-c:a', 'libmp3lame', sample])
    audio = base64.b64encode(sample.read_bytes()).decode()

    def fake_remote(provider, method, path, body=None, **kw):
        sent.append(body)
        return {'audio_base64': audio, 'alignment': {'characters': list('Hi'), 'character_start_times_seconds': [0, .2],
                                                     'character_end_times_seconds': [.2, .4]}}
    monkeypatch.setattr(integrations, 'remote', fake_remote)
    monkeypatch.setattr(integrations, 'secret', lambda p='': 'fixture-not-a-real-key')
    settings = {**isolated_db.settings(), 'elevenlabs_voice_id': 'VoiceA', 'elevenlabs_request_limit': 100}
    tuning = {'stability': .3, 'similarity_boost': .75, 'style': 0, 'use_speaker_boost': True, 'speed': 1.1}
    try:
        plain = integrations.voice_preview('Hi', settings)
        assert 'voice_settings' not in sent[-1] and sent[-1]['model_id'] == settings['elevenlabs_model']
        tuned = integrations.voice_preview('Hi', settings, model='eleven_v3', voice_settings=tuning)
        assert sent[-1]['voice_settings'] == tuning and sent[-1]['model_id'] == 'eleven_v3' and tuned['url'] != plain['url']
        assert integrations.voice_preview('Hi', settings, model='eleven_v3', voice_settings=tuning)['cached'] is True
        count = len(sent)
        take = integrations.voice_preview('Hi', settings, model='eleven_v3', voice_settings=tuning, nonce='take-2')
        assert len(sent) == count + 1 and take['url'] != tuned['url']
        with pytest.raises(ValueError):
            integrations.voice_preview('Hi', settings, model='../x')
    finally:
        sample.unlink(missing_ok=True)
        for record in (plain, tuned, take):
            name = record['url'].rsplit('/', 1)[-1]
            for suffix in ('.mp3', '.json'):
                (DATA / 'previews' / 'voices' / (name + suffix)).unlink(missing_ok=True)
