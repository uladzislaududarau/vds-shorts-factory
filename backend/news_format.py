"""Shape of the author's news file, shared by the app (backend/news.py) and the publishing tool (scripts/news.py).

Standard library only. The file is public and anyone's copy of the app reads it, so everything is checked: an entry
that does not fit is skipped, and links can only lead to the few sites the author uses.
"""

import re
from datetime import date
from urllib.parse import urlsplit

STYLES = ('notice', 'popup')   # notice: only in the bell; popup: also a window that jumps out
PLATFORMS = ('macos', 'windows', 'linux')
LINK_HOSTS = ('shorts-factory.xyz', 'github.com', 'youtube.com', 'youtu.be', 't.me')
MAX_ITEMS = 20
MAX_BYTES = 64 * 1024
LIMITS = {'title': 120, 'text': 1500, 'link_label': 40}


def _texts(value, name, required=True):
    """{'ru': '…', 'en': '…'}: one text per interface language."""
    if value is None and not required:
        return {}
    if not isinstance(value, dict) or not value:
        raise ValueError(f'{name}: нужен объект вида {{"ru": "…", "en": "…"}}')
    out = {}
    for lang, text in value.items():
        if not re.fullmatch(r'[a-z]{2}', str(lang)) or not isinstance(text, str) or not text.strip():
            raise ValueError(f'{name}: пустой текст или неизвестный язык «{lang}»')
        if len(text.strip()) > LIMITS[name]:
            raise ValueError(f'{name}: не длиннее {LIMITS[name]} символов')
        out[lang] = text.strip()
    return out


def _link(value):
    if not value:
        return ''
    if not isinstance(value, str) or len(value) > 500 or re.search(r'[\s\\]', value):
        raise ValueError('link: неверный адрес')
    url = urlsplit(value)
    host = (url.hostname or '').removeprefix('www.')
    if url.scheme != 'https' or url.username or url.password or host not in LINK_HOSTS:
        raise ValueError('link: только https-ссылки на ' + ', '.join(LINK_HOSTS))
    return value


def version_tuple(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{1,4}(\.\d{1,4}){0,3}', value):
        raise ValueError(f'неверный номер версии: {value!r}')
    parts = [int(part) for part in value.split('.')]
    return tuple(parts + [0] * (4 - len(parts)))


def parse_item(data):
    if not isinstance(data, dict):
        raise ValueError('новость должна быть объектом')
    ident = data.get('id')
    if not isinstance(ident, str) or not re.fullmatch(r'[A-Za-z0-9._-]{1,60}', ident):
        raise ValueError('id: латиница, цифры, точка, дефис; до 60 символов')
    style = data.get('style', 'notice')
    if style not in STYLES:
        raise ValueError('style: notice или popup')
    platforms = data.get('platforms') or []
    if not isinstance(platforms, list) or any(p not in PLATFORMS for p in platforms):
        raise ValueError('platforms: ' + ', '.join(PLATFORMS))
    item = {'id': ident, 'style': style, 'title': _texts(data.get('title'), 'title'),
            'text': _texts(data.get('text'), 'text'), 'link': _link(data.get('link')),
            'link_label': _texts(data.get('link_label'), 'link_label', required=False), 'platforms': platforms}
    for key in ('min_version', 'max_version'):
        if data.get(key):
            version_tuple(data[key])
            item[key] = data[key]
    if data.get('until'):
        date.fromisoformat(data['until'])
        item['until'] = data['until']
    return item


def parse_feed(data):
    """Every usable entry of the file; broken ones are left out instead of hiding the rest."""
    entries = data.get('news') if isinstance(data, dict) else None
    items, seen = [], set()
    for entry in entries[:MAX_ITEMS] if isinstance(entries, list) else []:
        try:
            item = parse_item(entry)
        except (ValueError, TypeError):
            continue
        if item['id'] not in seen:
            seen.add(item['id'])
            items.append(item)
    return items


def applies(item, version, platform, today):
    if item['platforms'] and platform not in item['platforms']:
        return False
    if 'until' in item and date.fromisoformat(item['until']) < today:
        return False
    try:
        current = version_tuple(version)
    except ValueError:
        return not ('min_version' in item or 'max_version' in item)
    if 'min_version' in item and current < version_tuple(item['min_version']):
        return False
    return not ('max_version' in item and current > version_tuple(item['max_version']))
