"""The local API answers only the studio's own session (backend/session.py).

A program on this computer without the session is refused, while the studio's own flows keep working: opening the
interface by its one-time link, video seeking, file downloads and the return from YouTube sign-in."""
import hashlib
import hmac
import importlib.util
import os
import stat
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import db, job_files, main, session

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def bare(client):
    """Another program on this computer: it knows the API and the local header, but not the studio's key."""
    return TestClient(main.app, headers={'X-Factory-Client': 'local'})


def foreign_cookie(issued=None):
    issued = str(int(issued or time.time()))
    mac = hmac.new(os.urandom(32), f'cookie|{issued}'.encode(), hashlib.sha256).hexdigest()
    return f'v1.{issued}.{mac}'


def with_cookie(value):
    browser = TestClient(main.app, headers={'X-Factory-Client': 'local'})
    browser.cookies.set(session.COOKIE, value)
    return browser


def test_private_data_and_changes_need_the_session(client, bare, source):
    for response in (bare.get('/api/sources'), bare.get(f'/api/sources/{source["id"]}'), bare.get('/api/settings'),
                     bare.post('/api/storage/clear-cache')):
        assert response.status_code == 401 and response.json()['code'] == 'session_required'
    for value in (foreign_cookie(), session.cookie_value(now=time.time() - 31 * 24 * 3600), 'v1.1.x', ''):
        assert bare.get('/api/sources', headers={'X-Factory-Session': value}).status_code == 401
        assert with_cookie(value).get('/api/sources').status_code == 401
    assert client.get('/api/sources').status_code == 200


def test_liveness_page_and_handshake_need_no_session(bare):
    assert bare.get('/api/health').json()['ok']
    assert bare.get('/').status_code == 200
    nonce = '0123456789abcdef0123'
    assert bare.get('/api/session/proof', params={'nonce': nonce}).json() == {'proof': session.proof(nonce)}
    assert bare.get('/api/session/proof', params={'nonce': 'short'}).status_code == 422


def test_a_one_time_link_signs_the_browser_in(client):
    browser = TestClient(main.app)
    response = browser.get('/api/session/start', params={'ticket': (ticket := session.ticket())}, follow_redirects=False)
    assert response.status_code == 303 and response.headers['location'] == '/'
    cookie = response.headers['set-cookie']
    assert cookie.startswith(session.COOKIE + '=') and 'HttpOnly' in cookie and 'SameSite=strict' in cookie
    assert 'Path=/api;' in cookie   # pages, scripts and fonts never carry it
    assert browser.get('/api/sources').status_code == 200

    stranger = TestClient(main.app)   # the same link again, an expired one, or one made with another key
    other_key = hmac.new(os.urandom(32), b'ticket|1|2', hashlib.sha256).hexdigest()
    for stale in (ticket, session.ticket(now=time.time() - 600), f't1.{int(time.time())}.abcd.{other_key}'):
        response = stranger.get('/api/session/start', params={'ticket': stale}, follow_redirects=False)
        assert response.status_code == 303 and 'set-cookie' not in response.headers
    assert stranger.get('/api/sources').status_code == 401


def test_a_session_in_use_is_renewed(client):
    response = with_cookie(session.cookie_value(now=time.time() - 2 * 24 * 3600)).get('/api/sources')
    assert response.status_code == 200 and session.COOKIE in response.headers.get('set-cookie', '')
    fresh = with_cookie(session.cookie_value()).get('/api/sources')
    assert fresh.status_code == 200 and 'set-cookie' not in fresh.headers


def test_video_seeking_and_downloads_work_only_with_the_session(client, bare, source, tmp_path, monkeypatch):
    (tmp_path / 'sources').mkdir()
    video = tmp_path / 'sources/interview.mp4'
    video.write_bytes(bytes(range(256)) * 64)
    monkeypatch.setattr(main, 'safe_path', lambda relative: (tmp_path / relative).resolve())
    monkeypatch.setattr(job_files, 'safe_path', lambda relative: (tmp_path / relative).resolve())
    db.execute('UPDATE sources SET path=? WHERE id=?', ('sources/interview.mp4', source['id']))
    path = f'/api/sources/{source["id"]}/media'

    seek = client.get(path, headers={'Range': 'bytes=1000-1999'})
    assert seek.status_code == 206 and seek.content == video.read_bytes()[1000:2000]
    assert seek.headers['content-range'] == f'bytes 1000-1999/{video.stat().st_size}'
    assert bare.get(path, headers={'Range': 'bytes=1000-1999'}).status_code == 401

    jid = db.uid()
    db.execute('INSERT INTO jobs(id,source_id,clip_id,kind,status,payload,checkpoints,created_at,updated_at) '
               'VALUES(?,?,?,?,?,?,?,?,?)', (jid, source['id'], None, 'download', 'Completed', '{}', '{}', time.time(), time.time()))
    download = client.get(f'/api/jobs/{jid}/file')
    assert download.status_code == 200 and download.content == video.read_bytes()
    assert download.headers['content-disposition'].startswith('attachment')
    assert bare.get(f'/api/jobs/{jid}/file').status_code == 401


def test_the_return_from_youtube_sign_in_needs_no_session(bare, monkeypatch):
    """Google sends the browser back to the studio; that request is checked by its one-time state instead."""
    from backend import publishing_auth
    assert bare.get('/api/publishing/oauth/callback', params={'state': 'unknown', 'code': 'x'}).status_code == 400
    seen = []
    monkeypatch.setattr(publishing_auth, 'callback', lambda state, code, error: seen.append((state, code)))
    response = bare.get('/api/publishing/oauth/callback', params={'state': 'one-time', 'code': 'granted'},
                        follow_redirects=False)
    assert response.status_code == 303 and response.headers['location'] == '/?settings=publish#settings'
    assert seen == [('one-time', 'granted')]


def test_the_launcher_opens_the_studio_by_a_one_time_link(client):
    spec = importlib.util.spec_from_file_location('studio_launcher', ROOT / 'scripts/launcher.py')
    launcher = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(launcher)
    link = launcher.studio_link('http://testserver')
    assert link.startswith('http://testserver/api/session/start?ticket=t1.')
    browser = TestClient(main.app)
    browser.get(link[len('http://testserver'):])
    assert browser.get('/api/sources').status_code == 200
    assert TestClient(main.app).get('/api/sources', headers=launcher.studio_headers()).status_code == 200


def test_the_key_file_is_created_once_and_private(tmp_path, monkeypatch):
    monkeypatch.setattr(session, 'KEY_FILE', tmp_path / '.secrets' / 'session.key')
    first = session._file_key()
    assert len(first) == 32 and session._file_key() == first
    if sys.platform != 'win32':
        assert stat.S_IMODE(session.KEY_FILE.stat().st_mode) == 0o600
    session.KEY_FILE.write_text('damaged')
    replaced = session._file_key()
    assert len(replaced) == 32 and replaced != first and session._file_key() == replaced
    assert [path.name for path in session.KEY_FILE.parent.iterdir()] == ['session.key']
