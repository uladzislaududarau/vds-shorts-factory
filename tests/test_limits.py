"""Request bodies are limited while they arrive (backend/limits.py), before they can fill the disk or the memory."""
import shutil
from collections import namedtuple

import pytest

from backend import limits, publishing_auth

Usage = namedtuple('Usage', 'total used free')
MB = 1024 ** 2


def chunks(total, size=64 * 1024):
    """A body without Content-Length, sent piece by piece."""
    sent = 0
    while sent < total:
        piece = min(size, total - sent)
        sent += piece
        yield b'x' * piece


@pytest.fixture
def saved(monkeypatch):
    calls = []
    monkeypatch.setattr(publishing_auth, 'save_client', lambda value: calls.append(value) or {'ok': True})
    return calls


def test_a_body_over_its_route_limit_is_refused_before_and_while_it_arrives(client, saved):
    big = b'{"installed": "' + b'x' * (70 * 1024) + b'"}'
    response = client.post('/api/publishing/client', content=big, headers={'Content-Type': 'application/json'})
    assert response.status_code == 413
    response = client.post('/api/publishing/client', content=chunks(200 * 1024), headers={'Content-Type': 'application/json'})
    assert response.status_code == 413
    assert saved == []
    assert client.post('/api/publishing/client', json={'installed': {}}).status_code == 200 and len(saved) == 1


def test_other_bodies_have_a_default_limit(client, monkeypatch):
    monkeypatch.setattr(limits, 'DEFAULT', 4096)
    assert client.put('/api/settings', content=b'{"values": {}}' + b' ' * 8192,
                      headers={'Content-Type': 'application/json'}).status_code == 413
    assert client.put('/api/settings', content=chunks(16384), headers={'Content-Type': 'application/json'}).status_code == 413
    assert client.get('/api/settings').status_code == 200


def test_uploads_reserve_disk_space_before_anything_is_written(client, monkeypatch, tmp_path):
    free = {'bytes': 600 * MB}   # the minimum free space in the settings is 512 MB
    monkeypatch.setattr(limits.shutil, 'disk_usage', lambda path: Usage(10 ** 12, 0, free['bytes']))
    spool = tmp_path / 'spool'   # where Starlette would write the form's files
    spool.mkdir()
    monkeypatch.setattr(limits.tempfile, 'gettempdir', lambda: str(spool))
    monkeypatch.setattr(limits, 'DATA', tmp_path)   # both copies on one disk (CI checks out to another drive on Windows)
    form = {'rights_status': 'owned', 'license': 'Authored test'}
    video = ('clip.mp4', b'\0' * (60 * MB), 'video/mp4')   # twice 60 MB does not fit into 600 − 512 MB
    response = client.post('/api/import/files', data=form, files={'files': video})
    assert response.status_code == 507 and 'места на диске' in response.json()['detail']
    assert client.get('/api/sources').json() == [] and list(spool.iterdir()) == []

    free['bytes'] = 10 ** 11
    # Uploads in progress count too: what another upload has reserved is not free.
    need = limits._reserve(1)
    limits._release(need)
    for device in need:
        limits._reserved[device] = 10 ** 11 - 600 * MB
    try:
        assert client.post('/api/import/files', data=form, files={'files': video}).status_code == 507
    finally:
        for device in need:
            limits._reserved[device] = 0
    assert client.post('/api/montage/media', data={'confirmed': 'true'}, files={'files': video}).status_code == 200


def test_an_upload_without_its_size_is_refused(client):
    response = client.post('/api/import/files', content=chunks(MB),
                           headers={'Content-Type': 'multipart/form-data; boundary=x'})
    assert response.status_code == 411


def test_route_limits():
    assert limits.limit_for('POST', '/api/montage/projects/abc/voice/voxcpm') == 8 * MB
    assert limits.limit_for('POST', '/api/motion/tasks/t1/frames') == 96 * MB
    assert limits.limit_for('PUT', '/api/montage/projects/abc') == limits.DEFAULT
    assert shutil is limits.shutil
