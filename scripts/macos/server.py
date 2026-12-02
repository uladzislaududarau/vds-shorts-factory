"""Bundled desktop server: lock state and bind before importing app/database code."""
import fcntl
import os
from pathlib import Path
import socket
import sys

code = Path(__file__).resolve().parent
sys.path.insert(0, str(code))
home = Path(os.environ['SHORTS_HOME'])
run = home / '.run'
run.mkdir(parents=True, exist_ok=True)
lock = (run / 'desktop.lock').open('w')
try:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    raise SystemExit('Another desktop instance is using this data directory.')
listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
try:
    listener.bind(('127.0.0.1', int(os.environ.get('SHORTS_PORT', '8765'))))
    listener.listen(128)
except OSError:
    raise SystemExit('Port is already in use. Quit the other Shorts Factory instance first.')
os.environ['VDS_DESKTOP'] = '1'
os.environ['VDS_SUPERVISED'] = '1'
import uvicorn
uvicorn.Server(uvicorn.Config('backend.main:app', host='127.0.0.1',
    port=listener.getsockname()[1], access_log=False)).run(sockets=[listener])
