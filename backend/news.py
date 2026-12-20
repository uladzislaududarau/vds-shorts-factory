"""News from the author: a bell in the top bar, and a pop-up window for the important ones.

The app only downloads one public file (NEWS_URL, written by scripts/news.py). Nothing about the user or their
work is sent, and Settings → «О программе» turns the check off. Offline or a broken file means no news, no errors.
"""

import json
import os
import platform
import threading
import time
from datetime import date

import httpx
from fastapi import APIRouter

from . import db
from .feedback import app_version
from .news_format import MAX_BYTES, applies, parse_feed

router = APIRouter(prefix='/api/news', tags=['News'])
NEWS_URL = os.environ.get('FACTORY_NEWS_URL',
                          'https://raw.githubusercontent.com/uladzislaududarau/vds-shorts-factory/news/announcements.json')
TIMEOUT = httpx.Timeout(8, connect=4)
CACHE_SECONDS = 9 * 60
_cache = {'at': 0.0, 'items': []}
_lock = threading.Lock()


def _download():
    with httpx.Client(timeout=TIMEOUT, follow_redirects=False) as client:
        with client.stream('GET', NEWS_URL, headers={'User-Agent': 'VDS-Shorts-Factory'}) as response:
            if response.status_code != 200:
                return []
            body = b''
            for chunk in response.iter_bytes():
                body += chunk
                if len(body) > MAX_BYTES:
                    return []
    return parse_feed(json.loads(body))


def _feed():
    with _lock:
        if not _cache['at'] or time.monotonic() - _cache['at'] >= CACHE_SECONDS:
            try:
                _cache['items'] = _download()
            except (httpx.HTTPError, ValueError, RecursionError):
                _cache['items'] = []
            _cache['at'] = time.monotonic()
        return _cache['items']


@router.get('')
def news():
    if not db.settings()['news_enabled']:
        return {'items': []}
    system = {'Darwin': 'macos', 'Windows': 'windows'}.get(platform.system(), 'linux')
    seen = {row['id'] for row in db.rows('SELECT id FROM news_seen')}
    version, today = app_version(), date.today()
    return {'items': [{**item, 'read': item['id'] in seen} for item in _feed() if applies(item, version, system, today)]}


@router.post('/{news_id}/seen')
def seen(news_id: str):
    db.execute('INSERT OR IGNORE INTO news_seen VALUES(?,?)', (news_id[:60], time.time()))
    return {'ok': True}
