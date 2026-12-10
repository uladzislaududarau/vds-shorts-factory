"""Optional local VoxCPM2 voice engine: one-time setup as a queue job and a service process run by Factory.

Everything lives in DATA/voxcpm, outside the read-only app bundle and separate from Factory's own Python:
  tools/    uv, installed with the app's pip when the source install has no .tools/uv (install.sh uses the same tool)
  python/   a uv-managed CPython: the app's signed runtime cannot load the engine's unsigned native libraries
  venv/     mlx-audio and the small web server from workers/voxcpm/requirements.lock
  model/    the pinned VoxCPM2 weights (~2.3 GB), downloaded only when the user starts the installation
  service.log
The service (workers/voxcpm/server.py) listens on 127.0.0.1:GOLOS_PORT. Factory starts it on demand, stops it on
shutdown, and the service exits by itself when idle or when Factory is gone.
"""
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import threading
import time
from collections import deque

import httpx
from fastapi import HTTPException

from . import db
from .config import CODE_ROOT, DATA, ROOT
from .media import check_job, check_space, run, stop_tree
from workers.voxcpm.model_config import MODEL_BYTES, MODEL_REVISION, MODEL_SIZES, model_available

KIND = 'voxcpm_install'
SERVICE = CODE_ROOT / 'workers' / 'voxcpm'
REQUIREMENTS = SERVICE / 'requirements.lock'
PYTHON_VERSION = '3.12'
UV_VERSION = '0.13.8'
# Measured on Apple Silicon: Python 67 MB + libraries 486 MB, plus the uv download cache while installing
# (removed afterwards). Reserve generously for the space check.
ENVIRONMENT_BYTES = 1_200_000_000
IDLE_EXIT = 20 * 60
START_TIMEOUT = 90
STOP_WAIT = 3.0
MODEL_START, MODEL_END = 25, 99
SPEED_WINDOW = 10  # seconds of download history behind the shown speed and time left
UNSUPPORTED = 'Локальный VoxCPM2 работает на Mac с Apple Silicon и macOS 14 или новее. Используйте ElevenLabs.'


def supported():
    """MLX publishes wheels for Apple Silicon with macOS 14 or newer only."""
    if sys.platform != 'darwin' or platform.machine() != 'arm64':
        return False
    try:
        return int(platform.mac_ver()[0].split('.')[0]) >= 14
    except ValueError:
        return False


def home():
    return DATA / 'voxcpm'


def python():
    return home() / 'venv' / 'bin' / 'python'


def model_dir():
    return home() / 'model'


def port():
    try:
        value = int(os.environ.get('GOLOS_PORT', '8787'))
    except ValueError:
        value = 0
    if not 1 <= value <= 65535:
        raise HTTPException(503, 'Укажите корректный порт GOLOS_PORT.')
    return value


def client(read_timeout: float):
    return httpx.Client(base_url=f'http://127.0.0.1:{port()}', timeout=httpx.Timeout(read_timeout, connect=2.0),
                        trust_env=False)


# ---------------------------------------------------------------- installation state

def requirements_digest():
    return hashlib.sha256(REQUIREMENTS.read_bytes() + PYTHON_VERSION.encode()).hexdigest()


def environment_ready():
    marker = home() / 'venv' / '.factory-requirements'
    try:
        return python().exists() and marker.read_text().strip() == requirements_digest()
    except OSError:
        return False


def model_ready():
    return model_available(model_dir()) and (model_dir() / f'.verified-{MODEL_REVISION}').exists()


def installed():
    return environment_ready() and model_ready()


def downloaded_bytes():
    """Finished files plus the resumable <name>.part files of workers/voxcpm/prepare_model.py."""
    folder = model_dir()
    total = 0
    for name in MODEL_SIZES:
        for path in (folder / name, folder / f'{name}.part'):
            if path.is_file():
                total += path.stat().st_size
    return min(total, MODEL_BYTES)


def install_job():
    row = db.one("SELECT id,status,stage,progress,error,checkpoints FROM jobs WHERE kind=? ORDER BY "
                 "CASE WHEN status IN ('Queued','Running','Paused') THEN 0 ELSE 1 END, created_at DESC LIMIT 1", (KIND,))
    if not row:
        return None
    progress = json.loads(row['checkpoints'] or '{}').get('download_progress') or {}
    return {'id': row['id'], 'status': row['status'], 'stage': row['stage'], 'progress': row['progress'],
            'error': row['error'], 'downloaded': progress.get('downloaded_bytes'), 'total': progress.get('total_bytes'),
            'speed': progress.get('speed')}


def _worker_stopped(job_id):
    """A paused job's worker notices the pause within a fraction of a second; resuming earlier would leave it running."""
    from .main import farm
    deadline = time.monotonic() + STOP_WAIT
    while (future := farm.active.get(job_id)) is not None and not future.done():
        if time.monotonic() > deadline:
            return False
        time.sleep(.1)
    return True


def enqueue_install():
    if not supported():
        raise HTTPException(409, UNSUPPORTED)
    if installed():
        return {'job_id': None}
    with db.WRITE_LOCK:
        row = db.one("SELECT id,status FROM jobs WHERE kind=? AND status IN ('Queued','Running','Paused') "
                     "ORDER BY created_at DESC LIMIT 1", (KIND,))
        if row:
            if row['status'] == 'Paused':
                if not _worker_stopped(row['id']):
                    raise HTTPException(409, 'Установка останавливается. Повторите через секунду.')
                db.job_update(row['id'], status='Queued', stage='Queued', error=None)
            return {'job_id': row['id']}
        jid, now = db.uid(), time.time()
        db.execute('INSERT INTO jobs(id,source_id,clip_id,kind,status,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
                   (jid, None, None, KIND, 'Queued', db.dump({'title': 'VoxCPM2'}), now, now))
    return {'job_id': jid}


# ---------------------------------------------------------------- installation job

def clean_env(**extra):
    """No PYTHONHOME/PYTHONPATH from the app's runtime and no developer settings leak into the engine."""
    keep = ('HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'SSL_CERT_FILE',
            'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy')
    env = {key: os.environ[key] for key in keep if key in os.environ}
    env.update(PATH='/usr/bin:/bin:/usr/sbin:/sbin', PYTHONDONTWRITEBYTECODE='1', PYTHONUNBUFFERED='1', PYTHONUTF8='1',
               HF_HOME=str(home() / 'hf'), HF_HUB_DISABLE_TELEMETRY='1', DO_NOT_TRACK='1')
    env.update(extra)
    return env


def find_uv(job_id):
    for candidate in (ROOT / '.tools/uv', CODE_ROOT / '.tools/uv', home() / 'tools/bin/uv'):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
    # The desktop app ships pip but not uv; the same pinned uv goes into the engine folder.
    run([sys.executable, '-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '--quiet',
         '--target', home() / 'tools', f'uv=={UV_VERSION}'], job_id, timeout=900)
    return home() / 'tools/bin/uv'


def install(job):
    """Each step is skipped when already done, so Retry/Resume continue where the last attempt stopped."""
    jid = job['id']

    def stage(name, progress):
        check_job(jid)
        db.job_update(jid, stage=name, progress=progress)
        db.log(jid, name)

    def step(message, *args, **kwargs):
        try:
            return run(*args, job_id=jid, **kwargs)
        except (RuntimeError, TimeoutError) as error:
            db.log(jid, str(error)[-2000:])
            raise ValueError(message) from None

    if not supported():
        raise ValueError(UNSUPPORTED)
    home().mkdir(parents=True, exist_ok=True)
    stage('Проверка свободного места', 2)
    missing = (0 if environment_ready() else ENVIRONMENT_BYTES) + (0 if model_ready() else MODEL_BYTES - downloaded_bytes())
    check_space(missing, db.settings()['min_free_mb'])
    if not environment_ready():
        stage('Подготовка установщика', 4)
        try:
            uv = find_uv(jid)
        except RuntimeError as error:
            db.log(jid, str(error)[-2000:])
            raise ValueError('Не удалось подготовить установщик VoxCPM2. Проверьте подключение к интернету и повторите установку.') from None
        uv_env = clean_env(UV_PYTHON_INSTALL_DIR=str(home() / 'python'), UV_CACHE_DIR=str(home() / 'cache'),
                           UV_NO_CONFIG='1', UV_HTTP_TIMEOUT='300', UV_CONCURRENT_DOWNLOADS='2', UV_NO_PROGRESS='1')
        stage('Установка Python для VoxCPM2', 7)
        step('Не удалось установить Python для VoxCPM2. Проверьте подключение к интернету и повторите установку.',
             [uv, 'venv', '--quiet', '--allow-existing', '--managed-python', '--python', PYTHON_VERSION, home() / 'venv'],
             timeout=1800, env=uv_env)
        stage('Установка библиотек VoxCPM2', 12)
        step('Не удалось установить библиотеки VoxCPM2. Проверьте подключение к интернету и повторите установку.',
             [uv, 'pip', 'install', '--quiet', '--python', python(), '--require-hashes', '-r', REQUIREMENTS],
             timeout=3600, env=uv_env)
        stage('Проверка библиотек VoxCPM2', 22)
        step('Библиотеки VoxCPM2 установились с ошибкой. Повторите установку.',
             [python(), '-E', '-s', '-B', '-c', 'import mlx.core, mlx_audio.tts, fastapi, uvicorn, multipart, soundfile'],
             timeout=600, env=clean_env())
        (home() / 'venv' / '.factory-requirements').write_text(requirements_digest())
        shutil.rmtree(home() / 'cache', ignore_errors=True)
    if not model_ready():
        stage('Загрузка модели VoxCPM2', MODEL_START)
        # The file grows in 1 MiB writes, so a 1 s window would flicker between 0 and the real speed.
        samples = deque([(time.monotonic(), downloaded_bytes())])
        reported = {'at': 0.0}

        def progress():
            now = time.monotonic()
            if now - reported['at'] < 1:
                return
            reported['at'] = now
            done = downloaded_bytes()
            samples.append((now, done))
            while len(samples) > 2 and now - samples[0][0] > SPEED_WINDOW:
                samples.popleft()
            began, start = samples[0]
            speed = (done - start) / (now - began) if now - began >= 1 else 0
            db.job_update(jid, progress=round(MODEL_START + (MODEL_END - MODEL_START) * done / MODEL_BYTES, 1),
                          checkpoints=db.dump({'download_progress': {'downloaded_bytes': done, 'total_bytes': MODEL_BYTES,
                                                                     'speed': max(0, round(speed))}}))

        step('Не удалось скачать модель VoxCPM2. Проверьте подключение к интернету и повторите: загрузка продолжится с места остановки.',
             [python(), '-E', '-s', '-B', SERVICE / 'prepare_model.py', model_dir()], timeout=12 * 3600,
             on_progress=progress, env=clean_env())
        db.job_update(jid, checkpoints=db.dump({'download_progress': {'downloaded_bytes': MODEL_BYTES,
                                                                       'total_bytes': MODEL_BYTES, 'speed': 0}}))
    if not installed():
        raise ValueError('Установка VoxCPM2 не завершена. Повторите установку.')
    shutil.rmtree(home() / 'hf', ignore_errors=True)
    db.log(jid, 'VoxCPM2 is installed')


# ---------------------------------------------------------------- service process

class _Service:
    lock = threading.Lock()
    process: subprocess.Popen | None = None
    error: str | None = None


SERVICE_STATE = _Service()


def probe(timeout=1.5):
    try:
        with client(timeout) as http:
            response = http.get('/api/status')
            response.raise_for_status()
            info = response.json()
    except (httpx.HTTPError, ValueError):
        return None
    return info if isinstance(info, dict) and info.get('engine') == 'VoxCPM2' else None


def _reap():
    """Turn an exited service into a status: an idle exit (code 0) is normal, anything else is shown to the user."""
    process = SERVICE_STATE.process
    if process is None or process.poll() is None:
        return
    SERVICE_STATE.process = None
    if process.returncode == 0:
        return
    try:
        tail = (home() / 'service.log').read_text(errors='replace')[-4000:]
    except OSError:
        tail = ''
    if 'address already in use' in tail.lower():
        SERVICE_STATE.error = f'Порт {port()} занят другой программой. Закройте её или задайте другой GOLOS_PORT.'
    else:
        SERVICE_STATE.error = 'Локальный движок VoxCPM2 остановился с ошибкой. Подробности в data/voxcpm/service.log.'


def start(restart=False):
    """Start the managed service unless it, or a studio the user runs separately, already answers.
    restart=True replaces the managed process, for example after the model failed to load."""
    with SERVICE_STATE.lock:
        if restart and SERVICE_STATE.process is not None and SERVICE_STATE.process.poll() is None:
            stop_tree(SERVICE_STATE.process)
            SERVICE_STATE.process = None
        _reap()
        if SERVICE_STATE.process is not None or probe():
            return
        if not supported():
            raise HTTPException(409, UNSUPPORTED)
        if not installed():
            raise HTTPException(409, 'Сначала установите VoxCPM2.')
        SERVICE_STATE.error = None
        env = clean_env(GOLOS_PORT=str(port()), GOLOS_MODEL_DIR=str(model_dir()), GOLOS_PRELOAD='1',
                        GOLOS_PARENT_PID=str(os.getpid()), GOLOS_IDLE_EXIT=str(IDLE_EXIT),
                        HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1')
        with (home() / 'service.log').open('wb') as log:
            SERVICE_STATE.process = subprocess.Popen(
                [str(python()), '-E', '-s', '-B', str(SERVICE / 'server.py')], cwd=SERVICE, env=env,
                stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)


def ensure_running(timeout=START_TIMEOUT):
    if probe():
        return
    start()
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if probe():
            return
        with SERVICE_STATE.lock:
            _reap()
            if SERVICE_STATE.process is None:
                raise HTTPException(503, SERVICE_STATE.error or 'Локальный движок VoxCPM2 остановился. Повторите попытку.')
        time.sleep(.5)
    raise HTTPException(504, 'Локальный движок VoxCPM2 не запустился вовремя.')


def shutdown():
    with SERVICE_STATE.lock:
        process, SERVICE_STATE.process = SERVICE_STATE.process, None
    if process is not None and process.poll() is None:
        stop_tree(process)


def status():
    info = probe()
    with SERVICE_STATE.lock:
        _reap()
        starting = info is None and SERVICE_STATE.process is not None
        error = SERVICE_STATE.error if info is None and not starting else None
    if info and info.get('error'):
        error = 'Не удалось загрузить модель VoxCPM2 в память. Подробности в data/voxcpm/service.log.'
    environment, model = environment_ready(), model_ready()
    return {
        'engine': 'VoxCPM2', 'supported': supported(), 'model_bytes': MODEL_BYTES,
        'installed': environment and model, 'environment': environment, 'model': model,
        'install': install_job(), 'running': info is not None, 'starting': starting,
        'available': bool(info and info.get('available') is True), 'loaded': bool(info and info.get('loaded') is True),
        'loading': bool(info and info.get('loading') is True), 'error': error,
    }
