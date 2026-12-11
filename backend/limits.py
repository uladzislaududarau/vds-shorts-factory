"""Request bodies are limited while they arrive, before they can fill the disk or the memory.

Starlette writes uploaded files to temporary files while it parses a form, before the endpoint sees them, and other
bodies are read into memory. So the limit cannot wait for the endpoint: a body larger than its route allows is refused
by its Content-Length before a byte is read, and reading stops as soon as the stream goes past it.

Video and audio uploads first reserve their size on the disk: Starlette's temporary copy plus the studio's own copy in
DATA/temp, on top of the minimum free space from the settings and of other uploads in progress.
"""
import os
import re
import shutil
import tempfile
import threading

from fastapi import HTTPException
from starlette.responses import JSONResponse

from . import db
from .config import DATA, DEFAULTS

MB = 1024 ** 2
UPLOADS = {('POST', '/api/import/files'), ('POST', '/api/montage/media')}
LIMITS = [  # (method, path pattern, bytes); everything else that has a body: DEFAULT
    ('POST', re.compile(r'/api/publishing/client'), 64 * 1024),             # an OAuth client JSON
    ('POST', re.compile(r'/api/youtube/cookies'), 2 * MB),                  # cookies.txt up to 1 MB
    ('POST', re.compile(r'/api/montage/voice/voxcpm/voices'), 8 * MB),      # a voice sample up to 3 MB
    ('POST', re.compile(r'/api/montage/projects/[^/]+/voice/voxcpm'), 8 * MB),
    ('POST', re.compile(r'/api/motion/tasks/[^/]+/frames'), 96 * MB),       # RGBA batches of ~24 MB
]
DEFAULT = 32 * MB
TOO_LARGE = 'Запрос слишком большой.'
NO_SPACE = 'Недостаточно места на диске для этой загрузки. Освободите место или загрузите меньше файлов за раз.'
NO_LENGTH = 'Укажите размер загрузки.'

_lock = threading.Lock()
_reserved = {}   # disk device → bytes promised to uploads in progress


def limit_for(method, path):
    for verb, pattern, size in LIMITS:
        if verb == method and pattern.fullmatch(path):
            return size
    return DEFAULT


def _reserve(length):
    """Promise length bytes twice (temporary and own copy) or raise when the disk cannot take them."""
    temp = tempfile.gettempdir()
    try:
        keep = db.settings()['min_free_mb'] * MB
    except Exception:
        keep = DEFAULTS['min_free_mb'] * MB
    need = {}
    for folder in (temp, DATA):
        device = os.stat(folder).st_dev
        place, amount = need.get(device, (folder, 0))
        need[device] = (place, amount + length)
    with _lock:
        for device, (folder, amount) in need.items():
            if amount > shutil.disk_usage(folder).free - keep - _reserved.get(device, 0):
                raise HTTPException(507, NO_SPACE)
        for device, (_, amount) in need.items():
            _reserved[device] = _reserved.get(device, 0) + amount
    return need


def _release(need):
    with _lock:
        for device, (_, amount) in need.items():
            _reserved[device] -= amount


class BodyLimit:
    """Pure ASGI, outside every other layer: it sees the body before anything reads it."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http' or scope['method'] in ('GET', 'HEAD', 'OPTIONS'):
            return await self.app(scope, receive, send)
        method, path = scope['method'], scope['path']
        length = next((value for name, value in scope['headers'] if name == b'content-length'), None)
        try:
            length = int(length) if length is not None else None
        except ValueError:
            length = None
        need = None
        try:
            if (method, path) in UPLOADS:
                if length is None:
                    raise HTTPException(411, NO_LENGTH)
                need = _reserve(length)
                limit = length
            else:
                limit = limit_for(method, path)
                if length is not None and length > limit:
                    raise HTTPException(413, TOO_LARGE)
        except HTTPException as refusal:
            return await JSONResponse({'detail': refusal.detail}, status_code=refusal.status_code)(scope, receive, send)

        # Past the limit the answer is 413 at once, and the application is told that the client has gone: it stops
        # reading (an exception would not survive the middleware between here and the endpoint as itself).
        received, refused = 0, False

        async def counted():
            nonlocal received, refused
            if refused:
                return {'type': 'http.disconnect'}
            message = await receive()
            if message['type'] == 'http.request':
                received += len(message.get('body', b''))
                if received > limit:
                    refused = True
                    await JSONResponse({'detail': TOO_LARGE}, status_code=413)(scope, receive, send)
                    return {'type': 'http.disconnect'}
            return message

        async def answer(message):
            if not refused:
                await send(message)

        try:
            await self.app(scope, counted, answer)
        except Exception:
            if not refused:   # a real error; after a refusal it is only the application noticing the disconnect
                raise
        finally:
            if need is not None:
                _release(need)
