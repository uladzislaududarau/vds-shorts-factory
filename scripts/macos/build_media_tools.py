#!/usr/bin/env python3
"""Build source-accompanied FFmpeg tools and ABI-compatible OpenCV media libraries."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile


def run(*args, cwd=None, env=None):
    print('+', ' '.join(map(str, args)), flush=True)
    subprocess.run(list(map(str,args)), cwd=cwd, env=env, check=True)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-lock',type=Path,required=True)
    parser.add_argument('--archives',type=Path,required=True)
    parser.add_argument('--work',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    work=args.work.resolve(); output=args.output.resolve()
    if ' ' in str(work): raise SystemExit('Use a build work path without spaces (upstream makefiles require this).')
    work.mkdir(parents=True,exist_ok=True); output.mkdir(parents=True,exist_ok=True)
    sources=json.loads(args.source_lock.read_text())
    roots={}
    for name,record in sources.items():
        archive=args.archives/record['file']
        assert hashlib.sha256(archive.read_bytes()).hexdigest()==record['sha256'], name+' source hash mismatch'
        destination=work/name
        if not destination.exists():
            destination.mkdir()
            with tarfile.open(archive) as t:
                t.extractall(destination,filter='data')
        roots[name]=next(p for p in destination.iterdir() if p.is_dir())
    env=dict(os.environ,MACOSX_DEPLOYMENT_TARGET='13.0',CFLAGS='-mmacosx-version-min=13.0',LDFLAGS='-mmacosx-version-min=13.0')
    prefix=work/'prefix'
    if not (prefix/'bin/pkgconf').exists():
        run('./configure','--prefix='+str(prefix),'--disable-shared','--enable-static',cwd=roots['pkgconf'],env=env)
        run('make','-j4',cwd=roots['pkgconf'],env=env);run('make','install',cwd=roots['pkgconf'],env=env)
    env.update(PATH=str(prefix/'bin')+':'+env['PATH'],PKG_CONFIG_LIBDIR=str(prefix/'lib/pkgconfig'),
        PKG_CONFIG_ALLOW_SYSTEM_CFLAGS='1',PKG_CONFIG_ALLOW_SYSTEM_LIBS='1',PKG_CONFIG=str(prefix/'bin/pkgconf'))
    if not (prefix/'bin/pkg-config').exists(): (prefix/'bin/pkg-config').symlink_to('pkgconf')
    if not (prefix/'lib/libx264.a').exists():
        run('./configure','--prefix='+str(prefix),'--enable-static','--disable-cli','--enable-pic',cwd=roots['x264'],env=env)
        run('make','-j4',cwd=roots['x264'],env=env);run('make','install',cwd=roots['x264'],env=env)
    if not (prefix/'lib/libmp3lame.a').exists():
        run('./configure','--prefix='+str(prefix),'--enable-static','--disable-shared','--disable-frontend','--disable-decoder','--with-pic',cwd=roots['lame'],env=env)
        run('make','-j4',cwd=roots['lame'],env=env);run('make','install',cwd=roots['lame'],env=env)
    configurations={}
    for mode in ('shared-lgpl','tools-gpl'):
        build=work/mode; build.mkdir(exist_ok=True)
        flags=['--prefix='+str(prefix),'--disable-autodetect','--disable-doc','--disable-debug','--disable-ffplay',
            '--enable-videotoolbox','--enable-audiotoolbox','--enable-securetransport','--enable-zlib',
            '--extra-cflags=-mmacosx-version-min=13.0','--extra-ldflags=-mmacosx-version-min=13.0',
            '--pkg-config='+str(prefix/'bin/pkgconf')]
        if mode=='tools-gpl': flags+=['--enable-static','--disable-shared','--enable-gpl','--enable-version3','--enable-libx264','--enable-libmp3lame','--pkg-config-flags=--static',
            '--extra-cflags=-I'+str(prefix/'include'),'--extra-ldflags=-L'+str(prefix/'lib')]
        else: flags+=['--enable-shared','--disable-static','--disable-programs']
        configurations[mode]=flags
        marker=build/'completed.json'
        if not marker.exists() or json.loads(marker.read_text())!=flags:
            run(roots['ffmpeg']/'configure',*flags,cwd=build,env=env)
            run('make','-j4',cwd=build,env=env)
            marker.write_text(json.dumps(flags))
        if mode=='tools-gpl':
            for name in ('ffmpeg','ffprobe'):
                shutil.copy2(build/name,output/name)
                run(output/name,'-version')
        else:
            shared=output/'opencv'; shared.mkdir(exist_ok=True)
            for library in build.glob('lib*/*.dylib'):
                if library.is_symlink(): continue
                shutil.copy2(library,shared/library.name)
            # The wheel uses full versioned filenames. Keep those names and use relative loads.
            mapping={p.name.split('.')[0]+'.'+p.name.split('.')[1]+'.dylib':p.name for p in shared.glob('*.dylib')}
            for library in shared.glob('*.dylib'):
                changes=['install_name_tool','-id','@loader_path/'+library.name]
                links=subprocess.check_output(['otool','-L',str(library)],text=True)
                for line in links.splitlines()[2:]:
                    dependency=line.strip().split(' (',1)[0]
                    name=Path(dependency).name
                    if name in mapping: changes+=['-change',dependency,'@loader_path/'+mapping[name]]
                run(*changes,library)
    licenses=output/'licenses'; (licenses/'sources').mkdir(parents=True,exist_ok=True)
    for name,record in sources.items():
        shutil.copy2(args.archives/record['file'],licenses/'sources'/record['file'])
    for filename in ('COPYING.GPLv2','COPYING.GPLv3','COPYING.LGPLv2.1','COPYING.LGPLv3','LICENSE.md'):
        shutil.copy2(roots['ffmpeg']/filename,licenses/filename)
    shutil.copy2(roots['x264']/'COPYING',licenses/'X264-COPYING')
    shutil.copy2(roots['lame']/'COPYING',licenses/'LAME-COPYING')
    shutil.copy2(Path(__file__),licenses/'build_media_tools.py')
    shutil.copy2(args.source_lock,licenses/'source-lock.json')
    (licenses/'build-configurations.json').write_text(json.dumps(configurations,indent=2)+'\n')
    (licenses/'README.txt').write_text('The ffmpeg and ffprobe executables are separate GPLv3-or-later programs built with x264 and LAME.\nThe replacement OpenCV FFmpeg dynamic libraries are LGPLv2.1-or-later, built without GPL or external codec libraries.\nComplete unmodified sources, exact source hashes, configuration and build script are included here.\nTo rebuild: python3.11 build_media_tools.py --source-lock source-lock.json --archives sources --work /tmp/vds-media-rebuild --output /tmp/vds-media-output\nBuild requirements: Apple Silicon Mac, Xcode command-line tools and make. No package-manager runtime libraries are linked.\n')
    binaries={str(p.relative_to(output)):hashlib.sha256(p.read_bytes()).hexdigest() for p in [output/'ffmpeg',output/'ffprobe',*(output/'opencv').glob('*.dylib')]}
    (output/'BUILD.json').write_text(json.dumps({'sources':sources,'binaries':binaries,'configurations':configurations},indent=2)+'\n')
    print('Media tools and corresponding source bundle ready:',output,flush=True)


if __name__=='__main__': main()
