#!/usr/bin/env python3
"""Exercise the actual bundle with isolated state and only its bundled tools."""
import argparse
import hashlib
import hmac
import json
import os
import secrets
from pathlib import Path
import socket
import shutil
import subprocess
import time
import urllib.request
import uuid


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('app', type=Path)
    parser.add_argument('--report-dir', type=Path, required=True)
    parser.add_argument('--headless', action='store_true')
    parser.add_argument('--regression-root', type=Path, help='Run authored media regression fixtures against bundled backend/runtime')
    args = parser.parse_args()
    app = args.app.resolve(); report = args.report_dir.resolve()
    report.mkdir(parents=True, exist_ok=True)
    # Unique state prevents an earlier check's completed tasks masking failures.
    home = report/('profile-'+uuid.uuid4().hex[:8])
    resources = app/'Contents/Resources'
    with socket.socket() as reserved:
        reserved.bind(('127.0.0.1', 0)); port = reserved.getsockname()[1]
    env = {k:v for k,v in os.environ.items() if not k.startswith(('PYTHON', 'SHORTS_'))}
    session_key = secrets.token_hex(32)   # the bundled API requires the studio's session (backend/session.py)
    env.update(SHORTS_HOME=str(home), SHORTS_PORT=str(port), VDS_SESSION_KEY=session_key,
        PATH=str(resources/'tools')+':/usr/bin:/bin:/usr/sbin:/sbin',
        PYTHONHOME=str(resources/'runtime'), PYTHONNOUSERSITE='1', PYTHONDONTWRITEBYTECODE='1',
        SSL_CERT_FILE=str(resources/'runtime/lib/python3.11/site-packages/certifi/cacert.pem'),
        NUMBA_CACHE_DIR=str(home/'data/temp/numba'), XDG_CACHE_HOME=str(home/'data/temp/cache'))
    subprocess.run(['codesign','--verify','--deep','--strict',str(app)],check=True)
    ui = {'skipped':'headless check; native window tested separately'}
    if not args.headless:
        subprocess.run([str(app/'Contents/MacOS/ShortsFactory'),'--smoke-splash'],env=env,check=True,timeout=30)
        splash=json.loads((home/'.run/splash-smoke.json').read_text())
        assert splash['imageLoaded'] and splash['centered']
        assert splash['animated'] != splash['reducedMotion']
        subprocess.run([str(app/'Contents/MacOS/ShortsFactory'),'--smoke-test'],env=env,check=True,timeout=150)
        ui=json.loads((home/'.run/webview-smoke.json').read_text())
        assert ui['title']=='VDS Shorts Factory' and not ui['overflow']
        assert ui['startupOverlayVisible'] is False
        assert 'VDS Shorts Factory' in ui['text'] and 'MIT' in ui['text'] and '127.0.0.1' not in ui['title']
        ui['splash']=splash
        print('PASS: centered logo splash, reduced-motion support, populated WebKit interface, splash dismissed',flush=True)
    python=resources/'runtime/bin/python3.11'
    native='''
import numpy, cv2, certifi, mlx.core as mx, numba, yt_dlp, yt_dlp_ejs
mx.eval(mx.array([1,2,3])+1)
assert mx.sum(mx.array([1,2,3])).item()==6
f=numba.njit(lambda x:x+1)
assert f(4)==5
print('PASS: bundled Python, OpenCV, MLX Metal, Numba JIT, yt-dlp')
'''
    subprocess.run([str(python),'-s','-B','-c',native],env=env,check=True,timeout=90)
    if args.regression_root:
        fixtures=report/'media-regressions'
        fixtures.mkdir(exist_ok=True)
        tests=fixtures/'tests'; tests.mkdir(exist_ok=True)
        for name in ('conftest.py','test_render.py','test_montage.py','test_audio_replacement.py'):
            shutil.copy2(args.regression_root/'tests'/name,tests/name)
        regression_env=dict(env,PYTHONPATH=str(resources/'app'),SHORTS_HOME=str(home/'regressions'),PYTEST_DISABLE_PLUGIN_AUTOLOAD='1')
        subprocess.run([str(python),'-s','-B','-m','pytest','-q','--junitxml='+str(report/'media-regressions.xml'),
            str(tests/'test_render.py'),
            str(tests/'test_montage.py')+'::test_real_montage_render_with_trim_audio_and_captions',
            str(tests/'test_audio_replacement.py')+'::test_real_mp4_excludes_original_sound_and_mixes_replacement'],
            env=regression_env,cwd=fixtures,check=True,timeout=600)
    log=(report/'api.log').open('wb')
    child=subprocess.Popen([str(python),'-s','-B',str(resources/'app/server.py')],env=env,
        cwd=resources/'app',stdout=log,stderr=subprocess.STDOUT)
    origin=f'http://127.0.0.1:{port}'
    def request(path, payload=None, content_type='application/json', method=None):
        body=json.dumps(payload).encode() if isinstance(payload,dict) else payload
        issued=str(int(time.time()))
        cookie='v1.'+issued+'.'+hmac.new(bytes.fromhex(session_key),('cookie|'+issued).encode(),hashlib.sha256).hexdigest()
        req=urllib.request.Request(origin+path,data=body,method=method,headers={'Content-Type':content_type,'X-Factory-Client':'local',
                                                                                'X-Factory-Session':cookie,'Origin':origin})
        with urllib.request.urlopen(req,timeout=30) as response:
            data=response.read()
            return json.loads(data) if 'application/json' in response.headers.get('Content-Type','') else data
    try:
        for _ in range(120):
            if child.poll() is not None: raise RuntimeError('Bundled API exited; see api.log')
            try:
                if request('/api/health')['desktop']: break
            except OSError: time.sleep(.25)
        else: raise RuntimeError('Bundled API startup timed out')
        # Isolated packaging fixture only. Never accept terms for an installed user profile.
        legal=request('/api/legal')
        assert request('/api/legal',{'accepted':True,'revision':legal['revision']})['accepted_at']
        video=report/'authored-fixture.mp4'
        subprocess.run([str(resources/'tools/ffmpeg'),'-hide_banner','-loglevel','error','-y',
            '-f','lavfi','-i','color=c=0x202020:size=640x360:rate=30','-f','lavfi','-i',
            'sine=frequency=440:sample_rate=48000','-t','4','-c:v','libx264','-preset','ultrafast','-c:a','aac',str(video)],env=env,check=True,timeout=30)
        # Exercise OpenCV's replaced FFmpeg libraries, not only Python import.
        subprocess.run([str(python),'-s','-B','-c',
            'import cv2,sys; c=cv2.VideoCapture(sys.argv[1],cv2.CAP_FFMPEG); ok,f=c.read(); assert ok and f.shape[:2]==(360,640); c.release()',
            str(video)],env=env,check=True,timeout=30)
        boundary='vds-check-'+uuid.uuid4().hex
        body=b''
        for key,value in [('rights_status','owned'),('license','Procedurally authored packaging fixture')]:
            body+=f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode()
        body+=f'--{boundary}\r\nContent-Disposition: form-data; name="files"; filename="fixture.mp4"\r\nContent-Type: video/mp4\r\n\r\n'.encode()+video.read_bytes()+f'\r\n--{boundary}--\r\n'.encode()
        imported=request('/api/import/files',body,'multipart/form-data; boundary='+boundary)[0]
        assert not imported.get('error'), imported
        clip=request('/api/sources/'+imported['source']['id']+'/manual-clip',{'start':0,'end':3})
        plan=clip['plan']; plan['subtitles']['enabled']=False
        request('/api/clips/'+clip['id']+'/plan',plan,method='PUT')
        job=request('/api/clips/'+clip['id']+'/render',{})['job_id']
        for _ in range(180):
            jobs=request('/api/jobs')
            status=next(item for item in jobs if item['id']==job)
            if status['status']=='Completed': break
            if status['status'] in ('Failed','Cancelled'): raise RuntimeError(str(status))
            time.sleep(.5)
        else: raise RuntimeError('Render timed out')
        result=request('/api/clips/'+clip['id']+'/media?download=true')
        assert len(result)>1000
        export=request('/api/exports',{'ids':[clip['id']]})
        archive=request(export['url'])
        assert archive[:2]==b'PK'
        (report/'rendered-fixture.mp4').write_bytes(result)
        print('PASS: bundled FFmpeg/FFprobe, file import, manual clip, queued render, MP4 and ZIP download',flush=True)
        (report/'result.json').write_text(json.dumps(dict(app=str(app),ui=ui,profile=str(home),render_bytes=len(result),zip_bytes=len(archive),passed=True),ensure_ascii=False,indent=2))
    finally:
        child.terminate()
        try: child.wait(timeout=25)
        except subprocess.TimeoutExpired: child.kill();child.wait()
        log.close()
    subprocess.run(['codesign','--verify','--deep','--strict',str(app)],check=True)
    print('PASS: bundle signature intact after use; user state stayed outside .app',flush=True)


if __name__=='__main__': main()
