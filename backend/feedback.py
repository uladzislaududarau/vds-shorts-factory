"""Support menu: questions, ideas and bug reports, relayed to the author's Telegram by the website's Worker.

The bot token never ships with the app: the app posts to shorts-factory.xyz/api/feedback, and the Worker holds
the token as a secret. Diagnostics are opt-in; the user sees exactly the text that will be sent.
"""

import json
import os
import platform
import plistlib
import shutil
import subprocess
import time
from pathlib import Path
from typing import Literal

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from . import db
from . import voxcpm_engine
from .config import APP_VERSION, CODE_ROOT, DATA, redact

router = APIRouter(prefix='/api/feedback', tags=['Support'])
FEEDBACK_URL = os.environ.get('FACTORY_FEEDBACK_URL', 'https://shorts-factory.xyz/api/feedback')
TIMEOUT = httpx.Timeout(20, connect=8)
FAILED_JOBS = 5


class Feedback(BaseModel):
    kind: Literal['support', 'idea', 'bug']
    subject: str = Field('', max_length=120)
    message: str = Field(min_length=5, max_length=4000)
    steps: str = Field('', max_length=4000)
    contact: str = Field('', max_length=120)
    diagnostics: bool = False
    language: str = Field('', max_length=10)


def app_version():
    """The bundle's own version: a local test build can be newer than APP_VERSION."""
    info = CODE_ROOT.parent.parent / 'Info.plist'
    try:
        return plistlib.loads(info.read_bytes()).get('CFBundleShortVersionString') or APP_VERSION
    except (OSError, plistlib.InvalidFileException):
        return APP_VERSION


def _sysctl(name):
    try:
        return subprocess.run(['sysctl', '-n', name], capture_output=True, text=True, timeout=2).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ''


def platform_line():
    if platform.system() == 'Darwin':
        name = f'macOS {platform.mac_ver()[0] or "?"}'
    else:
        name = f'{platform.system()} {platform.release()}'
    return f'{name} · {platform.machine()}'


def _private(text):
    text = redact(text)
    home = str(Path.home())
    return text.replace(home, '~') if home not in ('', '/') else text


def _age(seconds):
    minutes = int(seconds // 60)
    if minutes < 60:
        return f'{minutes} min ago'
    if minutes < 48 * 60:
        return f'{minutes // 60} h ago'
    return f'{minutes // 1440} d ago'


def diagnostics():
    """Plain English, so the report reads the same whatever the interface language is."""
    lines = [f'VDS Shorts Factory {app_version()}', platform_line()]
    chip = _sysctl('machdep.cpu.brand_string')
    memory = _sysctl('hw.memsize')
    hardware = [chip] if chip else []
    if memory.isdigit():
        hardware.append(f'{round(int(memory) / 1024**3)} GB RAM')
    try:
        hardware.append(f'{shutil.disk_usage(DATA).free / 1024**3:.1f} GB free')
    except OSError:
        pass
    if hardware:
        lines.append(' · '.join(hardware))
    lines.append('Desktop app' if os.environ.get('VDS_DESKTOP') == '1' else 'Run from source')
    try:
        voice = voxcpm_engine.status()
        state = ('not supported' if not voice['supported'] else 'running' if voice['running']
                 else 'installed' if voice['installed'] else 'not installed')
        lines.append(f'VoxCPM2: {state}')
    except Exception:  # noqa: BLE001 - the report must still be sent
        pass
    failed = db.rows("SELECT kind,stage,error,updated_at FROM jobs WHERE status='Failed' "
                     'ORDER BY updated_at DESC LIMIT ?', (FAILED_JOBS,))
    if failed:
        lines.append('')
        lines.append('Recent failed tasks:')
        now = time.time()
        for job in failed:
            error = ' '.join(_private(job['error'] or 'no message').split())[:300]
            lines.append(f'- {job["kind"]} ({job["stage"]}, {_age(now - job["updated_at"])}): {error}')
    else:
        lines.append('No failed tasks.')
    return '\n'.join(lines)[:3000]


@router.get('/diagnostics')
def feedback_diagnostics():
    return {'text': diagnostics()}


# The Worker answers with a short code; the user gets an actionable sentence.
ERRORS = {
    429: (429, 'Слишком много сообщений подряд. Подождите минуту и отправьте снова.'),
    503: (503, 'Приём сообщений ещё не настроен. Скопируйте текст и отправьте его автору другим способом.'),
    413: (422, 'Сообщение слишком длинное. Сократите текст или отправьте без сведений о системе.'),
    422: (422, 'Сервер не принял сообщение. Проверьте поля и отправьте снова.'),
}
OFFLINE = 'Не удалось связаться с сервером поддержки. Проверьте подключение к интернету и отправьте снова.'
FAILED = 'Сервер поддержки не смог доставить сообщение. Повторите позже или скопируйте текст и отправьте его автору другим способом.'


@router.post('')
def send_feedback(item: Feedback):
    message = item.message.strip()
    if len(message) < 5:
        raise HTTPException(422, 'Опишите вопрос хотя бы парой слов.')
    payload = {
        'kind': item.kind, 'subject': item.subject.strip(), 'message': message,
        'steps': item.steps.strip(), 'contact': item.contact.strip(),
        'diagnostics': diagnostics() if item.diagnostics else '',
        'app': {'version': app_version(), 'language': item.language, 'platform': platform_line()},
    }
    body = json.dumps(payload, ensure_ascii=False).encode()
    try:
        with httpx.Client(timeout=TIMEOUT, follow_redirects=False) as client:
            response = client.post(FEEDBACK_URL, content=body, headers={
                'Content-Type': 'application/json', 'User-Agent': f'VDS-Shorts-Factory/{app_version()}'})
    except httpx.HTTPError as error:
        raise HTTPException(502, OFFLINE) from error
    if response.status_code in ERRORS:
        status, detail = ERRORS[response.status_code]
        raise HTTPException(status, detail)
    try:
        reference = response.json().get('reference') if response.is_success else None
    except ValueError:
        reference = None
    if not reference:
        raise HTTPException(502, FAILED)
    return {'ok': True, 'reference': str(reference)[:16]}
