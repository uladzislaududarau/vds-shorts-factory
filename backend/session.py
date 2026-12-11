"""The studio's session: only the studio's own interface and tools may use its local API.

Whoever holds the studio's key opens the interface through a one-time link (a ticket): the Mac app, or
scripts/launcher.py for the browser on Windows, Linux and source installs. The link sets an HttpOnly cookie, and every
/api request must carry it (programs without cookies send the same value in X-Factory-Session). Other programs on this
computer, other users' accounts and web pages get 401.

The Mac app passes a new key to its server on every launch (VDS_SESSION_KEY) and, before it loads the interface, asks
the server to prove that it holds the same key (/api/session/proof). Other installations keep the key in
.secrets/session.key, readable only by this user, so a bookmark keeps working in the browser that opened the studio.
"""
import hashlib
import hmac
import os
import secrets
import threading
import time

from .config import ROOT, SERVER_PORT

COOKIE = f'vds_session_{SERVER_PORT}'   # cookies are not separated by port: one name per studio port
HEADER = 'x-factory-session'
COOKIE_AGE = 30 * 24 * 3600
REFRESH_AFTER = 24 * 3600              # a cookie in use is renewed daily, so it never expires during work
TICKET_AGE = 120
KEY_FILE = ROOT / '.secrets' / 'session.key'
# Reachable without the session: liveness, the session handshake itself, and Google's return to the studio after
# YouTube sign-in (it lands in the system browser and is checked by its one-time state instead).
PUBLIC = frozenset({'/api/health', '/api/session/start', '/api/session/proof', '/api/publishing/oauth/callback'})
REQUIRED = 'Откройте VDS Shorts Factory ярлыком или из меню приложений: эта страница не подключена к студии.'

_key = None
_used = {}
_lock = threading.Lock()


def _read_key():
    value = bytes.fromhex(KEY_FILE.read_text().strip())
    if len(value) < 32:
        raise ValueError('short key')
    return value


def key() -> bytes:
    global _key
    if _key is None:
        given = os.environ.get('VDS_SESSION_KEY')
        _key = bytes.fromhex(given) if given else _file_key()
    return _key


def _file_key():
    try:
        return _read_key()
    except (OSError, ValueError):
        pass
    KEY_FILE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    draft = KEY_FILE.with_name(f'.session.key.{os.getpid()}.{secrets.token_hex(4)}')
    descriptor = os.open(draft, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, 'w') as file:
        file.write(secrets.token_hex(32))
    try:
        try:
            os.link(draft, KEY_FILE)   # whoever comes first wins; the file never appears half written
        except FileExistsError:
            try:
                return _read_key()
            except (OSError, ValueError):   # a damaged key: replace it
                os.replace(draft, KEY_FILE)
                draft = None
        return _read_key()
    finally:
        if draft is not None:
            draft.unlink(missing_ok=True)


def sign(*parts: str) -> str:
    return hmac.new(key(), '|'.join(parts).encode(), hashlib.sha256).hexdigest()


def cookie_value(now=None) -> str:
    issued = str(int(now if now is not None else time.time()))
    return f'v1.{issued}.{sign("cookie", issued)}'


def cookie_age(value):
    """Seconds since the session value was issued, or None when it is not the studio's."""
    try:
        version, issued, mac = value.split('.')
    except (AttributeError, ValueError):
        return None
    if version != 'v1' or not issued.isdigit() or not hmac.compare_digest(mac, sign('cookie', issued)):
        return None
    age = time.time() - int(issued)
    return age if -300 < age < COOKIE_AGE else None


def ticket(now=None) -> str:
    issued, nonce = str(int(now if now is not None else time.time())), secrets.token_hex(16)
    return f't1.{issued}.{nonce}.{sign("ticket", issued, nonce)}'


def redeem(value) -> bool:
    """True once for a fresh ticket made with the studio's key."""
    try:
        version, issued, nonce, mac = value.split('.')
    except (AttributeError, ValueError):
        return False
    if version != 't1' or not issued.isdigit() or not hmac.compare_digest(mac, sign('ticket', issued, nonce)):
        return False
    now = time.time()
    if not -60 < now - int(issued) < TICKET_AGE:
        return False
    with _lock:
        for old, used_at in list(_used.items()):
            if used_at < now - 2 * TICKET_AGE:
                del _used[old]
        if nonce in _used:
            return False
        _used[nonce] = now
    return True


def proof(nonce: str) -> str:
    return sign('proof', nonce)


def set_cookie(response):
    # Only /api needs it: pages, scripts and fonts never carry it, so they cannot hand it to another program.
    response.set_cookie(COOKIE, cookie_value(), max_age=COOKIE_AGE, path='/api', httponly=True, samesite='strict')


def open_url(origin=None) -> str:
    """A one-time link that opens the studio in a browser (used by scripts/launcher.py)."""
    return f'{origin or f"http://127.0.0.1:{SERVER_PORT}"}/api/session/start?ticket={ticket()}'


def headers() -> dict:
    """For the studio's own scripts that call the API directly."""
    return {'X-Factory-Client': 'local', 'X-Factory-Session': cookie_value()}
