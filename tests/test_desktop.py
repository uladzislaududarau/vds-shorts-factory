"""Desktop packaging must never write into the signed code bundle."""
import json
import os
from pathlib import Path
import subprocess
import sys
import socket

import pytest


def test_desktop_separates_state_from_code_and_keeps_worker_imports(tmp_path):
    code = Path(__file__).resolve().parents[1]
    script = '''
import json
from backend import config, main, publishing_auth
print(json.dumps(dict(root=str(config.ROOT),code=str(config.CODE_ROOT),
    dist=str(main.dist),redirect=publishing_auth.REDIRECT,health=main.health())))
'''
    env = {**os.environ, 'SHORTS_HOME': str(tmp_path/'User Data'), 'SHORTS_PORT': '18765', 'VDS_DESKTOP': '1', 'VDS_SUPERVISED': '1'}
    result = json.loads(subprocess.check_output([sys.executable, '-c', script], cwd=code, env=env))
    assert result['root'] == str(tmp_path/'User Data')
    assert result['code'] == str(code)
    assert result['dist'] == str(code/'frontend/dist')
    assert result['redirect'] == 'http://127.0.0.1:18765/api/publishing/oauth/callback'
    assert result['health']['desktop'] and result['health']['managed']
    assert (tmp_path/'User Data/data/models').is_dir()


def test_desktop_stop_sets_flag_without_launching_legacy_launcher(client, monkeypatch):
    from backend import main
    monkeypatch.setenv('VDS_DESKTOP', '1')
    monkeypatch.setenv('VDS_SUPERVISED', '1')
    signalled = []
    monkeypatch.setattr(main, 'graceful_exit', lambda: signalled.append(True))
    try:
        assert client.post('/api/system/stop').json() == {'stopping': True}
        assert (main.ROOT/'.run/stop-requested').exists()
        assert signalled == [True]
    finally:
        (main.ROOT/'.run/stop-requested').unlink(missing_ok=True)


@pytest.mark.skipif(sys.platform == 'win32', reason='scripts/macos/server.py is the macOS desktop bundle server (POSIX fcntl lock)')
def test_occupied_port_does_not_open_database_or_import_backend(tmp_path):
    script = Path(__file__).resolve().parents[1]/'scripts/macos/server.py'
    with socket.socket() as occupied:
        occupied.bind(('127.0.0.1', 0)); occupied.listen()
        env = {**os.environ, 'SHORTS_HOME': str(tmp_path), 'SHORTS_PORT': str(occupied.getsockname()[1])}
        process = subprocess.run([sys.executable, str(script)], env=env, capture_output=True, text=True, timeout=10)
    assert process.returncode != 0
    assert 'Port is already in use' in process.stderr
    assert not (tmp_path/'database').exists()
