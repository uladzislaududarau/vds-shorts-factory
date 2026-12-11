#!/usr/bin/env python3
"""Prepare and notarize a review candidate on a slow connection. Never publish it."""
import argparse
import fcntl
import hashlib
import json
import os
import plistlib
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
BASE = Path.home()/'Desktop/VDS Shorts Factory Builds'


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--identity',required=True)
    parser.add_argument('--notary-profile',default='vds-shorts-factory')
    parser.add_argument('--output',type=Path,default=BASE/'Release 2.0.5.noindex')
    parser.add_argument('--version',default='2.0.5')
    parser.add_argument('--media-tools',type=Path,required=True)
    args=parser.parse_args()
    output=args.output.expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)
    lock = (output/'job.lock').open('w')
    try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError: raise SystemExit('A release-candidate job is already running.')
    def state(stage, **values):
        data=dict(stage=stage,pid=os.getpid(),updated=time.time(),published=False,**values)
        temporary=output/'status.tmp'
        temporary.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n')
        temporary.replace(output/'status.json')
        print(stage,flush=True)
    try:
        state('freezing_source')
        subprocess.run(['npm','--prefix',str(ROOT/'frontend'),'run','build'],check=True,cwd=ROOT)
        snapshot=output/'source-snapshot'
        if snapshot.exists(): raise RuntimeError('Source snapshot already exists; use a new output directory for a new candidate.')
        snapshot.mkdir()
        ignored=shutil.ignore_patterns('__pycache__','*.pyc')
        for name in ('backend','workers','tests','docs'):
            shutil.copytree(ROOT/name,snapshot/name,ignore=ignored)
        for name in ('src','dist','public'):
            shutil.copytree(ROOT/'frontend'/name,snapshot/'frontend'/name,ignore=ignored)
        for name in ('package.json','package-lock.json','tsconfig.json','vite.config.ts','index.html'):
            source=ROOT/'frontend'/name
            if source.exists(): shutil.copy2(source,snapshot/'frontend'/name)
        modules=ROOT/'frontend/node_modules'
        for directory,folders,files in os.walk(modules):
            folders[:]=[name for name in folders if name not in ('.bin','.cache','.vite')]
            for name in files:
                if name.upper().startswith(('LICENSE','COPYING','NOTICE')):
                    source=Path(directory)/name; target=snapshot/'frontend/node_modules'/source.relative_to(modules)
                    target.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(source,target)
        (snapshot/'scripts').mkdir()
        shutil.copy2(ROOT/'scripts/build_app.py',snapshot/'scripts/build_app.py')
        shutil.copytree(ROOT/'scripts/macos',snapshot/'scripts/macos',ignore=ignored)
        for name in ('LICENSE','THIRD_PARTY_NOTICES.md','README.md'):
            shutil.copy2(ROOT/name,snapshot/name)
        manifest={str(p.relative_to(snapshot)):hashlib.sha256(p.read_bytes()).hexdigest() for p in snapshot.rglob('*') if p.is_file()}
        (output/'source-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
        shutil.make_archive(str(output/('VDS-Shorts-Factory-'+args.version+'-source')), 'zip', snapshot)
        state('building_and_notarizing',source_snapshot=str(snapshot))
        subprocess.run([sys.executable,str(snapshot/'scripts/macos/build.py'),
            '--python',sys.executable,'--identity',args.identity,'--output',str(output),
            '--download-cache',str(BASE/'download-cache'),'--check-native',
            '--media-tools',str(args.media_tools.resolve()),'--version',args.version,
            '--notary-profile',args.notary_profile,'--image-format','ULMO'],check=True,cwd=snapshot)
        dmg=output/f'VDS-Shorts-Factory-{args.version}-macOS-arm64.dmg'
        state('checking_final_disk_image',dmg=str(dmg))
        mounted=plistlib.loads(subprocess.check_output(['hdiutil','attach','-readonly','-nobrowse','-plist',str(dmg)]))
        mount=next(Path(item['mount-point']) for item in mounted['system-entities'] if 'mount-point' in item)
        try:
            subprocess.run(['spctl','--assess','--type','execute','--verbose=2',str(mount/'VDS Shorts Factory.app')],check=True)
            subprocess.run([sys.executable,str(snapshot/'scripts/macos/check.py'),str(mount/'VDS Shorts Factory.app'),
                '--report-dir',str(output/'qa-final-dmg')],check=True)
            installed=output/'qa-install.noindex/Applications/VDS Shorts Factory.app'
            installed.parent.mkdir(parents=True,exist_ok=True)
            subprocess.run(['ditto',str(mount/'VDS Shorts Factory.app'),str(installed)],check=True)
            subprocess.run(['codesign','--verify','--deep','--strict',str(installed)],check=True)
            subprocess.run(['spctl','--assess','--type','execute','--verbose=2',str(installed)],check=True)
            install_env={k:v for k,v in os.environ.items() if not k.startswith(('PYTHON','SHORTS_'))}
            install_env['SHORTS_HOME']=str(output/'qa-install-profile')
            with socket.socket() as reserved:
                reserved.bind(('127.0.0.1',0));install_env['SHORTS_PORT']=str(reserved.getsockname()[1])
            subprocess.run([str(installed/'Contents/MacOS/ShortsFactory'),'--smoke-test'],env=install_env,check=True,timeout=150)
            ui=json.loads((output/'qa-install-profile/.run/webview-smoke.json').read_text())
            assert ui['title']=='VDS Shorts Factory' and not ui['startupOverlayVisible']
            shutil.rmtree(installed.parent.parent)
        finally:
            subprocess.run(['hdiutil','detach',str(mount)],check=True)
        state('notarized_candidate_ready',dmg=str(dmg),
            clean_physical_mac_tested=False,
            note='Apple accepted; tickets stapled; final read-only DMG passed isolated native/runtime/render checks on the build Mac. Separate clean-Mac testing remains. Nothing was published.')
    except BaseException as error:
        state('stopped_with_error',error=str(error),log=str(output/'build.log'))
        raise


if __name__=='__main__': main()
