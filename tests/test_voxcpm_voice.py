import io
import json
import math
import struct
import sys
import wave

import httpx
import pytest

from backend import config, montage, voxcpm_engine, voxcpm_voice


def wav(seconds, frequency=350):
    rate = 8000
    data = io.BytesIO()
    with wave.open(data, 'wb') as audio:
        audio.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
        audio.writeframes(b''.join(
            struct.pack('<h', int(5000 * math.sin(2 * math.pi * frequency * i / rate)))
            for i in range(round(seconds * rate))
        ))
    return data.getvalue()


@pytest.fixture
def golos(monkeypatch, tmp_path):
    root = tmp_path / 'data'
    for folder in ('temp', 'media', 'words'):
        (root / folder).mkdir(parents=True)
    monkeypatch.setattr(config, 'DATA', root)
    monkeypatch.setattr(voxcpm_voice, 'DATA', root)
    monkeypatch.setattr(voxcpm_engine, 'DATA', root)
    monkeypatch.setattr(montage, 'DATA', root)
    monkeypatch.setattr(montage, 'MEDIA_DIR', root / 'media')
    monkeypatch.setattr(montage, 'WORDS_DIR', root / 'words')

    studio = {'running': True, 'available': True, 'code': 200, 'output': wav(3.25), 'requests': []}

    def handle(request):
        if not studio['running']:
            raise httpx.ConnectError('Golos Studio is stopped', request=request)
        if request.url.path == '/api/status':
            return httpx.Response(200, json={
                'available': studio['available'], 'loaded': False, 'engine': 'VoxCPM2',
            })
        assert request.url.path == '/api/speech'
        studio['requests'].append(request.read())
        if not studio['available']:
            return httpx.Response(503)
        return httpx.Response(studio['code'], content=studio['output'], headers={'Content-Type': 'audio/wav'})

    # A verified engine (see voxcpm_engine.current_route) that answers through the mock transport.
    route = ('managed', tmp_path / 'engine.sock')
    monkeypatch.setattr(voxcpm_engine, 'current_route', lambda: route if studio['running'] else None)
    monkeypatch.setattr(voxcpm_engine, 'ensure_running', lambda timeout=None: route)
    monkeypatch.setattr(voxcpm_engine, 'client', lambda timeout, route=None: httpx.Client(
        base_url='http://localhost', transport=httpx.MockTransport(handle),
    ))
    monkeypatch.setattr(voxcpm_engine, 'port', lambda: 1)   # no real Golos Studio is looked for
    return studio


def test_voxcpm_status_validation_and_retry(client, golos):
    project = client.post('/api/montage/projects', json={'title': 'VoxCPM2'}).json()
    path = f'/api/montage/projects/{project["id"]}/voice/voxcpm'
    status_path = '/api/montage/voice/voxcpm/status'

    def generate(sample):
        return client.post(path, data={'text': '  Проверка озвучки  '},
                           files={'reference': ('sample.wav', sample, 'audio/wav')})

    for invalid in (b'RIFFxxxxWAVE', wav(2), wav(31), wav(3)[:-2]):
        assert generate(invalid).status_code == 422
    assert not golos['requests']
    reference = wav(3, 210)
    golos['running'] = False
    status = client.get(status_path).json()
    assert status['engine'] == 'VoxCPM2' and status['model_bytes'] == 2_300_904_017
    assert not status['installed'] and status['install'] is None
    assert {key: status[key] for key in ('running', 'starting', 'available', 'loaded', 'loading', 'error')} == {
        'running': False, 'starting': False, 'available': False, 'loaded': False, 'loading': False, 'error': None,
    }
    assert generate(reference).status_code == 503
    golos.update(running=True, available=False)
    assert client.get(status_path).json()['running']
    assert not client.get(status_path).json()['available']
    assert generate(reference).status_code == 503
    golos.update(available=True, code=429)
    assert client.get(status_path).json()['available']
    assert generate(reference).status_code == 429
    golos['code'] = 500
    assert generate(reference).status_code == 502
    assert client.get('/api/montage/media?kind=audio').json() == []

    golos['code'] = 200
    for attempt in range(2):
        response = generate(reference)
        assert response.status_code == 200, response.text
        take = response.json()
        assert take['words'] is None and take['label'] == 'VoxCPM2'
        assert take['characters'] == len('Проверка озвучки')
        media = take['media']
        assert media['kind'] == 'audio' and media['duration'] == 3.25
        assert client.get(media['media_url']).content == golos['output']
        if attempt:
            assert media['id'] == first_id
        first_id = media['id']
    assert len(client.get('/api/montage/media?kind=audio').json()) == 1
    assert 'Проверка озвучки'.encode() in golos['requests'][-1]
    assert reference in golos['requests'][-1]
    assert client.get(f'/api/montage/projects/{project["id"]}').json()['last_voice']['text'] == 'Проверка озвучки'
    assert not list((voxcpm_voice.DATA / 'temp').iterdir())


def test_voxcpm_take_uses_whisper_for_voice_captions(client, golos, monkeypatch):
    project = client.post('/api/montage/projects', json={'title': 'Voice captions'}).json()
    project_path = f'/api/montage/projects/{project["id"]}'
    response = client.post(project_path + '/voice/voxcpm', data={'text': 'Проверка'},
                           files={'reference': ('sample.wav', wav(3), 'audio/wav')})
    assert response.status_code == 200, response.text
    media = response.json()['media']
    plan = project['plan']
    plan['caption_source'], plan['language'] = 'voice', 'ru'
    plan['audio'] = [{'id': 'voice1', 'kind': 'voice', 'media_id': media['id'], 'at': 1.25, 'duration': media['duration'], 'lane': 1}]
    plan['audio_lanes'] = 2
    response = client.put(project_path, json={'title': project['title'], 'plan': plan, 'revision': project['revision']})
    assert response.status_code == 200, response.text
    assert response.json()['voice_words'][media['id']] is None

    response = client.post(project_path + '/recognize')
    assert not response.json()['ready']
    job = montage.db.one('SELECT * FROM jobs WHERE id=?', (response.json()['job_id'],))
    real_run = montage.run
    recognized = {'word': 'Проверка', 'start': .25, 'end': .8}

    def run(args, *rest, **kwargs):
        if list(args[1:3]) == ['-m', 'workers.transcribe']:
            assert args[-1] == 'ru'
            with wave.open(str(args[3]), 'rb') as audio:
                assert audio.getnchannels() == 1 and audio.getframerate() == 16000
            args[4].write_text(json.dumps({'segments': [{'words': [recognized]}]}), encoding='utf-8')
            return
        return real_run(args, *rest, **kwargs)

    monkeypatch.setattr(montage, 'run', run)
    from threading import Semaphore
    montage.recognise_project(job, Semaphore(1), Semaphore(1))
    words = client.get(project_path).json()['voice_words'][media['id']]
    assert words == [recognized]
    assert client.post(project_path + '/recognize').json()['ready']


# ---------------------------------------------------------------- local engine: installation and service process

@pytest.fixture
def engine_home(monkeypatch, tmp_path):
    root = tmp_path / 'data'
    (root / 'temp').mkdir(parents=True)
    monkeypatch.setattr(voxcpm_engine, 'DATA', root)
    monkeypatch.setattr(voxcpm_engine, 'supported', lambda: True)
    monkeypatch.setattr(voxcpm_engine, 'check_space', lambda *args: None)
    monkeypatch.setattr(voxcpm_engine, 'find_uv', lambda job_id: tmp_path / 'uv')
    return root / 'voxcpm'


def fake_installer(monkeypatch, fail_download=False):
    """Stands in for uv, the engine's Python and the weight download; records every command."""
    calls = []

    def run(args, job_id=None, timeout=0, on_progress=None, env=None):
        args = [str(a) for a in args]
        calls.append(args)
        assert env is not None and 'PYTHONHOME' not in env
        if args[1] == 'venv':
            python = voxcpm_engine.python()
            python.parent.mkdir(parents=True, exist_ok=True)
            python.write_text('')
        elif args[-1].endswith('model'):
            model = voxcpm_engine.model_dir()
            partial = model / 'model.safetensors.part'
            model.mkdir(parents=True, exist_ok=True)
            partial.write_bytes(b'x' * 1000)
            voxcpm_engine.time.sleep(.01)
            on_progress()
            if fail_download:
                raise RuntimeError('python: ConnectionError: read timed out')
            partial.unlink()
            for name in voxcpm_engine.MODEL_SIZES:
                with (model / name).open('wb') as file:
                    file.truncate(voxcpm_engine.MODEL_SIZES[name])
            (model / f'.verified-{voxcpm_engine.MODEL_REVISION}').touch()
        return ''

    monkeypatch.setattr(voxcpm_engine, 'run', run)
    return calls


def install_job(db):
    started = voxcpm_engine.enqueue_install()['job_id']
    db.execute("UPDATE jobs SET status='Running' WHERE id=?", (started,))
    return db.one('SELECT * FROM jobs WHERE id=?', (started,))


def test_voxcpm_install_resumes_after_a_failed_download(client, isolated_db, engine_home, monkeypatch):
    status_path = '/api/montage/voice/voxcpm/status'
    monkeypatch.setattr(voxcpm_engine, 'probe', lambda timeout=1.5: None)
    assert not client.get(status_path).json()['installed']

    calls = fake_installer(monkeypatch, fail_download=True)
    job = install_job(isolated_db)
    # A second click while the job exists returns the same job.
    assert client.post('/api/montage/voice/voxcpm/install').json()['job_id'] == job['id']
    with pytest.raises(ValueError, match='загрузка продолжится'):
        voxcpm_engine.install(job)
    assert [c[1] for c in calls[:3]] == ['venv', 'pip', '-E']
    assert '--require-hashes' in calls[1] and calls[1][-1].endswith('requirements.lock')
    assert voxcpm_engine.environment_ready() and not voxcpm_engine.model_ready()
    progress = json.loads(isolated_db.one('SELECT checkpoints FROM jobs WHERE id=?', (job['id'],))['checkpoints'])
    assert progress['download_progress'] == {'downloaded_bytes': 1000, 'total_bytes': voxcpm_engine.MODEL_BYTES, 'speed': 0}
    log = json.loads(isolated_db.one('SELECT logs FROM jobs WHERE id=?', (job['id'],))['logs'])
    assert any('read timed out' in entry['message'] for entry in log)

    # Retry: the environment is kept, only the download runs again.
    isolated_db.execute("UPDATE jobs SET status='Failed' WHERE id=?", (job['id'],))
    calls = fake_installer(monkeypatch)
    job = install_job(isolated_db)
    voxcpm_engine.install(job)
    assert len(calls) == 1 and calls[0][-1] == str(voxcpm_engine.model_dir())
    assert voxcpm_engine.installed()
    status = client.get(status_path).json()
    assert status['installed'] and status['install']['id'] == job['id']
    assert client.post('/api/montage/voice/voxcpm/install').json() == {'job_id': None}

    # A changed lock file makes the environment stale; the model stays.
    (engine_home / 'venv' / '.factory-requirements').write_text('old')
    assert not voxcpm_engine.installed() and voxcpm_engine.model_ready()


def test_voxcpm_install_resumes_a_paused_job_and_is_listed(client, isolated_db, engine_home, monkeypatch):
    from concurrent.futures import Future
    from backend.main import farm
    first = client.post('/api/montage/voice/voxcpm/install').json()['job_id']
    isolated_db.execute("UPDATE jobs SET status='Paused' WHERE id=?", (first,))
    # Resume clicked before the paused worker has stopped: the job must not go back to the queue under it.
    worker = Future()
    monkeypatch.setitem(farm.active, first, worker)
    monkeypatch.setattr(voxcpm_engine, 'STOP_WAIT', .3)
    response = client.post('/api/montage/voice/voxcpm/install')
    assert response.status_code == 409 and 'останавливается' in response.json()['detail']
    assert isolated_db.one('SELECT status FROM jobs WHERE id=?', (first,))['status'] == 'Paused'
    worker.set_result(None)  # the worker has seen the pause and exited
    assert client.post('/api/montage/voice/voxcpm/install').json()['job_id'] == first
    assert isolated_db.one('SELECT status FROM jobs WHERE id=?', (first,))['status'] == 'Queued'
    listed = next(job for job in client.get('/api/jobs').json() if job['id'] == first)
    assert listed['kind'] == 'voxcpm_install' and listed['source_name'] == 'VoxCPM2'


def test_voxcpm_unsupported_platform_keeps_elevenlabs(client, monkeypatch, engine_home):
    monkeypatch.setattr(voxcpm_engine, 'supported', lambda: False)
    monkeypatch.setattr(voxcpm_engine, 'probe', lambda timeout=1.5: None)
    status = client.get('/api/montage/voice/voxcpm/status').json()
    assert not status['supported'] and not status['running']
    response = client.post('/api/montage/voice/voxcpm/install')
    assert response.status_code == 409 and 'ElevenLabs' in response.json()['detail']
    assert client.post('/api/montage/voice/voxcpm/start').status_code == 409
    # The ElevenLabs route is still there and validates its own input.
    project = client.post('/api/montage/projects', json={'title': 'ElevenLabs'}).json()
    assert client.post(f'/api/montage/projects/{project["id"]}/voice', json={}).status_code == 422


FAKE_SERVICE = '''
import json, os, socketserver
from http.server import BaseHTTPRequestHandler
assert os.environ["GOLOS_PRELOAD"] == "1" and os.environ["HF_HUB_OFFLINE"] == "1"
assert int(os.environ["GOLOS_PARENT_PID"]) == os.getppid()
class Status(BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps({"engine": "VoxCPM2", "available": True, "loaded": False, "loading": True, "error": None}).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(body)
    def log_message(self, *args): pass
socketserver.UnixStreamServer(os.environ["GOLOS_SOCKET"], Status).serve_forever()
'''


# VoxCPM2 runs on Apple Silicon Macs only; on Windows the venv's python.exe is a launcher with the real
# interpreter as its child, so the service's parent-PID check cannot hold there (and there are no Unix sockets).
@pytest.mark.skipif(sys.platform == 'win32', reason='the managed VoxCPM2 service runs on macOS only')
def test_voxcpm_service_starts_on_a_private_socket_reports_loading_and_stops(client, engine_home, monkeypatch, tmp_path):
    import os
    import stat
    service = tmp_path / 'service'
    service.mkdir()
    (service / 'server.py').write_text(FAKE_SERVICE)
    engine_home.mkdir(parents=True)
    monkeypatch.setattr(voxcpm_engine, 'SERVICE', service)
    monkeypatch.setattr(voxcpm_engine, 'python', lambda: __import__('pathlib').Path(sys.executable))
    monkeypatch.setattr(voxcpm_engine, 'installed', lambda: True)
    monkeypatch.setattr(voxcpm_engine, 'port', lambda: 1)
    try:
        assert client.post('/api/montage/voice/voxcpm/start').status_code == 200
        assert voxcpm_engine.ensure_running(timeout=20)[0] == 'managed'
        status = client.get('/api/montage/voice/voxcpm/status').json()
        assert status['running'] and status['loading'] and not status['loaded'] and status['error'] is None
        process = voxcpm_engine.SERVICE_STATE.process
        socket = voxcpm_engine.SERVICE_STATE.socket
        assert process.poll() is None
        assert stat.S_IMODE(os.stat(socket.parent).st_mode) == 0o700   # only this user can reach the socket
    finally:
        voxcpm_engine.shutdown()
    assert process.poll() is not None and not socket.parent.exists()
    assert not client.get('/api/montage/voice/voxcpm/status').json()['running']

    (service / 'server.py').write_text('raise SystemExit(1)\n')
    with pytest.raises(voxcpm_engine.HTTPException) as failure:
        voxcpm_engine.ensure_running(timeout=20)
    assert failure.value.status_code == 503 and 'остановился с ошибкой' in failure.value.detail
    assert voxcpm_engine.SERVICE_STATE.socket is None


@pytest.fixture
def separate_studio(engine_home, golos_dirs, monkeypatch):
    """A Golos Studio the user runs separately on a TCP port; it records every speech request it receives."""
    import socketserver
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer
    received = []

    class Studio(BaseHTTPRequestHandler):
        def do_GET(self):
            self.reply(200, json.dumps({'engine': 'VoxCPM2', 'available': True, 'loaded': True, 'loading': False}).encode(),
                       'application/json')

        def do_POST(self):
            received.append(self.rfile.read(int(self.headers['Content-Length'])))
            self.reply(200, wav(3.25), 'audio/wav')

        def reply(self, code, body, kind):
            self.send_response(code)
            self.send_header('Content-Type', kind)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    class Server(HTTPServer):
        def server_bind(self):   # skips the reverse DNS lookup that stalls on CI Macs
            socketserver.TCPServer.server_bind(self)
            self.server_name, self.server_port = '127.0.0.1', self.server_address[1]

    server = Server(('127.0.0.1', 0), Studio)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv('GOLOS_PORT', str(server.server_address[1]))
    who = {'listener': {'command': '/Users/me/golos-studio/.venv/bin/python server.py', 'folder': '/Users/me/golos-studio'}}
    monkeypatch.setattr(voxcpm_engine, 'listener', lambda port: who['listener'])   # what lsof would report
    yield {'received': received, 'who': who}
    server.shutdown()
    server.server_close()


@pytest.fixture
def golos_dirs(monkeypatch, tmp_path):
    root = tmp_path / 'data'
    for folder in ('temp', 'media', 'words'):
        (root / folder).mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(config, 'DATA', root)
    monkeypatch.setattr(voxcpm_voice, 'DATA', root)
    monkeypatch.setattr(montage, 'DATA', root)
    monkeypatch.setattr(montage, 'MEDIA_DIR', root / 'media')
    monkeypatch.setattr(montage, 'WORDS_DIR', root / 'words')
    return root


def test_speech_goes_only_to_a_connected_studio_that_is_still_the_same_program(client, separate_studio):
    project = client.post('/api/montage/projects', json={'title': 'Golos Studio'}).json()

    def generate():
        return client.post(f'/api/montage/projects/{project["id"]}/voice/voxcpm', data={'text': 'Проверка'},
                           files={'reference': ('sample.wav', wav(3, 210), 'audio/wav')})

    status = client.get('/api/montage/voice/voxcpm/status').json()
    assert not status['running']
    assert generate().status_code == 409           # not connected: nothing is sent
    assert separate_studio['received'] == []

    connected = client.post('/api/montage/voice/voxcpm/studio')
    assert connected.status_code == 200 and connected.json()['running']
    response = generate()
    assert response.status_code == 200, response.text
    assert len(separate_studio['received']) == 1 and 'Проверка'.encode() in separate_studio['received'][0]

    # Another program now listens on the port (or the studio moved): it gets nothing until connected again.
    separate_studio['who']['listener'] = {'command': '/Applications/Other.app/Contents/MacOS/Other', 'folder': '/'}
    assert generate().status_code == 503
    separate_studio['who']['listener'] = None       # another user's program, or nothing at all
    assert generate().status_code == 503
    assert len(separate_studio['received']) == 1


def load_prepare(monkeypatch):
    import importlib
    import sys
    monkeypatch.syspath_prepend(str(voxcpm_engine.SERVICE))
    for name in ('model_config', 'prepare_model'):
        sys.modules.pop(name, None)
    module = importlib.import_module('prepare_model')
    monkeypatch.setattr(module.time, 'sleep', lambda seconds: None)
    monkeypatch.setattr(module, 'tls_context', lambda: None)
    return module


@pytest.fixture
def weights_server():
    """Serves files with Range support; the first full request is cut off halfway, like a dropped connection."""
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    state = {'files': {}, 'ranges': [], 'cut': True}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            body = state['files'][self.path.rsplit('/', 1)[-1]]
            start = int(self.headers.get('Range', 'bytes=0-')[6:].rstrip('-'))
            state['ranges'].append(start)
            self.send_response(206 if start else 200)
            self.send_header('Content-Length', str(len(body) - start))
            self.end_headers()
            if state['cut'] and not start and len(body) > 1000:
                state['cut'] = False
                self.wfile.write(body[:len(body) // 2])
                self.wfile.flush()
                self.connection.shutdown(2)
                return
            self.wfile.write(body[start:])

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    state['url'] = f'http://127.0.0.1:{server.server_address[1]}/{{repo}}/{{revision}}/{{name}}'
    yield state
    server.shutdown()


def test_prepare_model_resumes_a_dropped_download_and_checks_the_hash(monkeypatch, tmp_path, weights_server):
    import hashlib
    prepare = load_prepare(monkeypatch)
    weights, config_json = bytes(range(256)) * 400, b'{"model": "voxcpm2"}'
    weights_server['files'] = {'model.safetensors': weights, 'config.json': config_json}
    monkeypatch.setattr(prepare, 'URL', weights_server['url'])
    monkeypatch.setattr(prepare, 'MODEL_SIZES', {'config.json': len(config_json), 'model.safetensors': len(weights)})
    monkeypatch.setattr(prepare, 'MODEL_SHA256', {'model.safetensors': hashlib.sha256(weights).hexdigest()})
    model = tmp_path / 'model'
    (model / '.cache/huggingface/download').mkdir(parents=True)
    (model / '.cache/huggingface/download/old.incomplete').write_bytes(b'x' * 10)

    prepare.main(model)
    assert (model / 'model.safetensors').read_bytes() == weights
    assert (model / 'config.json').read_bytes() == config_json
    # The cut-off transfer continued from the received half instead of starting over.
    assert weights_server['ranges'] == [0, 0, len(weights) // 2]
    assert (model / prepare.VERIFIED).exists() and not (model / '.cache').exists()
    assert not list(model.glob('*.part'))

    # Damaged bytes are detected and removed, never kept as the model.
    (model / 'model.safetensors').unlink()
    weights_server['files']['model.safetensors'] = weights[:-1] + b'\0'
    with pytest.raises(SystemExit, match='checksum mismatch'):
        prepare.main(model)
    assert not (model / 'model.safetensors').exists() and not (model / 'model.safetensors.part').exists()
    assert not (model / prepare.VERIFIED).exists()


def test_voxcpm_service_runs_all_mlx_work_on_one_thread(monkeypatch):
    """MLX streams belong to the thread that made them: the preload and every synthesis must share one thread."""
    import importlib
    import sys
    import threading
    from fastapi.testclient import TestClient
    monkeypatch.syspath_prepend(str(voxcpm_engine.SERVICE))
    for name in ('model_config', 'server'):
        sys.modules.pop(name, None)
    server = importlib.import_module('server')
    used = []
    monkeypatch.setattr(server, 'model_available', lambda directory: True)
    monkeypatch.setattr(server, 'model', lambda: used.append(threading.get_ident()))
    monkeypatch.setattr(server, 'synthesize', lambda text, reference: used.append(threading.get_ident()) or b'RIFF')
    try:
        server.MLX.submit(server.preload).result()
        with TestClient(server.app, base_url='http://127.0.0.1') as service:
            for _ in range(3):
                answer = service.post('/api/speech', data={'text': 'Привет'}, files={'reference': ('r.wav', wav(4), 'audio/wav')})
                assert answer.status_code == 200 and answer.content == b'RIFF'
    finally:
        server.MLX.shutdown()
        sys.modules.pop('server', None)
    assert len(used) == 4 and len(set(used)) == 1 and used[0] != threading.get_ident()


def test_saved_voices_need_consent_and_speak_by_id(client, golos):
    voices = '/api/montage/voice/voxcpm/voices'
    sample = wav(4, 260)

    def save(name, consent='true', data=sample):
        return client.post(voices, data={'name': name, 'consent': consent},
                           files={'sample': ('voice.wav', data, 'audio/wav')})

    assert save('Анна', consent='false').status_code == 422
    assert save('   ').status_code == 422
    assert save('Анна', data=wav(2)).status_code == 422
    assert client.get(voices).json()['voices'] == []
    anna = save('  Анна   диктор ').json()
    assert anna['name'] == 'Анна диктор' and anna['duration'] == 4
    assert client.get(anna['url']).content == sample
    assert (voxcpm_voice.DATA / 'voices' / f'{anna["id"]}.wav').exists()

    renamed = client.patch(f'{voices}/{anna["id"]}', json={'name': 'Анна'})
    assert renamed.status_code == 200 and renamed.json()['name'] == 'Анна'
    assert client.patch(f'{voices}/{anna["id"]}', json={'name': ' '}).status_code == 422

    project = client.post('/api/montage/projects', json={'title': 'Голоса'}).json()
    path = f'/api/montage/projects/{project["id"]}/voice/voxcpm'
    assert client.post(path, data={'text': 'Привет'}).status_code == 422
    assert client.post(path, data={'text': 'Привет', 'voice_id': 'missing'}).status_code == 404
    response = client.post(path, data={'text': 'Привет', 'voice_id': anna['id']})
    assert response.status_code == 200, response.text
    result = response.json()
    assert result['label'] == 'VoxCPM2 · Анна' and result['media']['name'] == 'AI-озвучка · VoxCPM2 · Анна.wav'
    assert sample in golos['requests'][-1]
    assert client.get(voices).json()['voices'][0]['used_at']

    for i in range(voxcpm_voice.MAX_VOICES - 1):
        assert save(f'Голос {i}').status_code == 200
    assert save('Лишний').status_code == 409
    assert client.delete(f'{voices}/{anna["id"]}').json() == {'deleted': True}
    assert not (voxcpm_voice.DATA / 'voices' / f'{anna["id"]}.wav').exists()
    assert client.get(anna['url']).status_code == 404
    # The take made with the deleted voice stays in the montage.
    takes = client.get(f'/api/montage/projects/{project["id"]}/voice/takes').json()['takes']
    assert [t['label'] for t in takes] == ['VoxCPM2 · Анна']


def test_voice_takes_history_rename_reuse_and_delete(client, golos):
    project = client.post('/api/montage/projects', json={'title': 'Дубли'}).json()
    base = f'/api/montage/projects/{project["id"]}'

    def take(text, frequency):
        golos['output'] = wav(3.25, frequency)
        response = client.post(base + '/voice/voxcpm', data={'text': text},
                               files={'reference': ('sample.wav', wav(3), 'audio/wav')})
        assert response.status_code == 200, response.text
        return response.json()

    first, second = take('Первый дубль', 300), take('Второй дубль', 420)
    assert first['media']['id'] != second['media']['id']
    takes = client.get(base + '/voice/takes').json()['takes']
    assert [t['text'] for t in takes] == ['Второй дубль', 'Первый дубль']
    assert takes[0]['id'] == second['take_id'] and takes[0]['provider'] == 'voxcpm' and takes[0]['name'] == ''
    assert takes[1]['media_url'] == first['media']['media_url'] and takes[1]['duration'] == 3.25

    # The same file again moves its take to the top instead of adding a copy.
    again = take('Первый дубль', 300)
    assert again['take_id'] == first['take_id']
    assert [t['text'] for t in client.get(base + '/voice/takes').json()['takes']] == ['Первый дубль', 'Второй дубль']

    renamed = client.patch(f'{base}/voice/takes/{first["take_id"]}', json={'name': '  Спокойный   '})
    assert renamed.json()['name'] == 'Спокойный'
    detail = client.get(f'{base}/voice/takes/{first["take_id"]}').json()
    assert detail['name'] == 'Спокойный' and detail['words'] is None
    assert client.patch(f'{base}/voice/takes/{first["take_id"]}', json={'name': ''}).json()['name'] == ''

    other = client.post('/api/montage/projects', json={'title': 'Чужой'}).json()
    assert client.get(f'/api/montage/projects/{other["id"]}/voice/takes/{first["take_id"]}').status_code == 404
    assert client.delete(f'{base}/voice/takes/{second["take_id"]}').json() == {'deleted': True}
    assert [t['id'] for t in client.get(base + '/voice/takes').json()['takes']] == [first['take_id']]
    assert client.get(second['media']['media_url']).status_code == 200

    client.delete(base)
    assert montage.db.rows('SELECT * FROM voice_takes WHERE project_id=?', (project['id'],)) == []


def test_voice_on_timeline_before_history_appears_as_take(client, golos):
    project = client.post('/api/montage/projects', json={'title': 'Старый'}).json()
    base = f'/api/montage/projects/{project["id"]}'
    media = client.post(base + '/voice/voxcpm', data={'text': 'Старая озвучка'},
                        files={'reference': ('sample.wav', wav(3), 'audio/wav')}).json()['media']
    montage.db.execute('DELETE FROM voice_takes')
    plan = project['plan']
    plan['audio'] = [{'id': 'v1', 'kind': 'voice', 'label': 'VoxCPM2', 'media_id': media['id'], 'at': 0, 'duration': media['duration'], 'lane': 0}]
    assert client.put(base, json={'title': 'Старый', 'plan': plan, 'revision': project['revision']}).status_code == 200
    takes = client.get(base + '/voice/takes').json()['takes']
    assert [(t['media_id'], t['provider'], t['text']) for t in takes] == [(media['id'], 'voxcpm', 'Старая озвучка')]
