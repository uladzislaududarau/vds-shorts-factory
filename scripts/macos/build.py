#!/usr/bin/env python3
"""Build a self-contained arm64 .app and DMG. No user data or installation caches.

Default signing is ad-hoc, for local testing ONLY. Public release requires
--identity 'Developer ID Application: ...' and --notary-profile <Keychain profile>.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
NAME = 'VDS Shorts Factory'
TOOLS = {
    'ffmpeg': ('https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffmpeg.zip',
               '1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1'),
    'ffprobe': ('https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffprobe.zip',
                '6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd'),
    'node': ('https://nodejs.org/dist/v26.13.1/node-v26.13.1-darwin-arm64.tar.xz',
             'af6202f5370a3a5209e85dc543758dfd9f44c8726626a236730cd603a67a8559'),
}

def run(*args, **kwargs):
    return subprocess.run([str(a) for a in args], check=True, **kwargs)

@contextmanager
def workspace(output):
    # Build/QA copies must not appear as installed apps in Spotlight.
    stage = Path(tempfile.mkdtemp(prefix='build-', suffix='.noindex', dir=output))
    try:
        yield stage
    except BaseException:
        print('Build workspace retained for diagnosis/resume:', stage, flush=True)
        raise
    else:
        shutil.rmtree(stage)

def codesign(*args):
    error = ''
    for attempt in range(5):
        try:
            result = subprocess.run(['codesign', *map(str,args)], stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE, timeout=120)
            if result.returncode == 0: return
            error = result.stderr.decode('utf-8','replace')
        except subprocess.TimeoutExpired:
            error = 'Apple timestamp/signing request timed out'
        if attempt < 4: time.sleep(2**attempt)
    raise RuntimeError('Code signing failed after retries: '+error)

def download(url, path, digest):
    if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == digest:
        return
    partial = path.with_suffix(path.suffix+'.part')
    if path.exists() and not partial.exists(): path.rename(partial)
    print('Downloading (resumable)', path.name, flush=True)
    run('curl', '-fsSL', '--retry', '3', '--retry-all-errors', '--connect-timeout', '20',
        '--continue-at', '-', '--output', partial, url)
    if hashlib.sha256(partial.read_bytes()).hexdigest() != digest:
        raise SystemExit('SHA-256 mismatch: '+str(partial)+'; remove the partial file before retrying')
    partial.replace(path)

def tools(target, cache, media=None):
    target.mkdir()
    for name, (url, digest) in TOOLS.items():
        if media and name in ('ffmpeg', 'ffprobe'):
            manifest = json.loads((media/'BUILD.json').read_text())
            assert hashlib.sha256((media/name).read_bytes()).hexdigest() == manifest['binaries'][name]
            shutil.copy2(media/name, target/name)
            continue
        archive = cache / url.rsplit('/', 1)[-1]
        download(url, archive, digest)
        if name == 'node':
            import tarfile
            with tarfile.open(archive) as tar:
                for suffix in ('bin/node', 'LICENSE'):
                    member = tar.getmember('node-v26.13.1-darwin-arm64/'+suffix)
                    with tar.extractfile(member) as source:
                        (target / ('node' if suffix=='bin/node' else 'NODE-LICENSE')).write_bytes(source.read())
        else:
            with zipfile.ZipFile(archive) as z:
                (target / name).write_bytes(z.read(name))
        (target / name).chmod(0o755)
        run(target / name, '-version' if name != 'node' else '--version', stdout=subprocess.DEVNULL)
    (target/'SOURCE.json').write_text(json.dumps(TOOLS, indent=2)+'\n')
    if media:
        shutil.copy2(media/'BUILD.json', target/'MEDIA-BUILD.json')
        (target/'SOURCE.json').write_text(json.dumps({'media':'MEDIA-BUILD.json','node':TOOLS['node']},indent=2)+'\n')

def opencv_media(site, media, resources):
    """Replace wheel FFmpeg with source-accompanied LGPL libraries, then prune unused loads."""
    cv = site/'cv2'; libraries = cv/'.dylibs'
    manifest = json.loads((media/'BUILD.json').read_text())
    replaced = []
    for source in (media/'opencv').glob('*.dylib'):
        relative = str(source.relative_to(media))
        assert hashlib.sha256(source.read_bytes()).hexdigest() == manifest['binaries'][relative]
        shutil.copy2(source, libraries/source.name); replaced.append(source.name)
    root = cv/'cv2.abi3.so'
    by_abi = {'.'.join(p.name.split('.')[:2]):p.name for p in (media/'opencv').glob('*.dylib')}
    changes = ['install_name_tool']
    for line in subprocess.check_output(['otool','-L',str(root)],text=True).splitlines()[1:]:
        dependency = line.strip().split(' (',1)[0]
        name = Path(dependency).name
        replacement = by_abi.get('.'.join(name.split('.')[:2]))
        if replacement:
            changes += ['-change',dependency,'@loader_path/.dylibs/'+replacement]
    if len(changes)>1: run(*changes,root,stderr=subprocess.PIPE)
    visited = set(); pending = [root]
    while pending:
        binary = pending.pop()
        if binary in visited: continue
        visited.add(binary)
        lines = subprocess.check_output(['otool','-L',str(binary)],text=True).splitlines()
        for line in lines[1 if binary == root else 2:]:
            dependency = line.strip().split(' (',1)[0]
            if dependency.startswith(('/usr/lib/','/System/Library/')): continue
            if not dependency.startswith('@loader_path/'):
                raise RuntimeError('Unexpected OpenCV native dependency: '+dependency)
            path = (binary.parent/dependency.removeprefix('@loader_path/')).resolve()
            if not path.is_relative_to(cv.resolve()) or not path.is_file():
                raise RuntimeError('Missing OpenCV native dependency: '+str(path))
            pending.append(path)
    removed = []
    for binary in libraries.glob('*.dylib'):
        if binary.resolve() not in visited:
            removed.append(binary.name); binary.unlink()
        else:
            run('install_name_tool','-id','@loader_path/'+binary.name,binary,stderr=subprocess.PIPE)
    shutil.copytree(media/'licenses',resources/'licenses/media',dirs_exist_ok=True)
    shutil.copytree(HERE/'notices',resources/'licenses/additional',dirs_exist_ok=True)
    (resources/'licenses/OPENCV-MEDIA.json').write_text(json.dumps(dict(
        replaced=replaced,removed=removed,retained=sorted(p.name for p in libraries.glob('*.dylib'))),indent=2)+'\n')
    print('OpenCV: replaced FFmpeg with source-built LGPL libraries; removed',len(removed),'unused native libraries',flush=True)

def python_notices(site, resources):
    import importlib.metadata
    index = []
    for distribution in importlib.metadata.distributions(path=[str(site)]):
        texts = []
        for relative in distribution.files or []:
            path = site/relative
            if path.is_file() and path.name.upper().startswith(('LICENSE','LICENCE','COPYING','NOTICE')):
                destination = resources/'licenses/python'/distribution.metadata['Name']/relative
                # Do not follow metadata paths outside the copied runtime.
                if not path.resolve().is_relative_to(site.resolve()): continue
                destination.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(path,destination)
                texts.append(str(destination.relative_to(resources)))
        index.append(dict(name=distribution.metadata['Name'],version=distribution.version,
            license=distribution.metadata.get('License-Expression') or distribution.metadata.get('License'),texts=texts))
    (resources/'licenses/PYTHON-PACKAGES.json').write_text(json.dumps(index,indent=2)+'\n')

def macho(path):
    if not path.is_file() or path.is_symlink(): return False
    with path.open('rb') as stream: magic = stream.read(4)
    return magic in (b'\xcf\xfa\xed\xfe', b'\xce\xfa\xed\xfe', b'\xca\xfe\xba\xbe', b'\xbe\xba\xfe\xca', b'\xfe\xed\xfa\xcf')

def local_tools(target, source):
    """Local test builds can vendor Homebrew tools; recursively relocate every dylib.

    This is deliberately excluded from public releases: release tools use the pinned
    publisher archives above, with their own distribution/source notices.
    """
    target.mkdir(); libs = target/'lib'; libs.mkdir()
    pending = []; originals = {}; receipts = set()
    def copy(path, destination):
        original = path.resolve()
        if destination.exists():
            if originals[destination] != original: raise RuntimeError('Conflicting dylib '+str(destination))
            return
        shutil.copy2(original, destination); originals[destination] = original
        pending.append(destination)
        for parent in original.parents:
            if (parent/'INSTALL_RECEIPT.json').exists(): receipts.add(parent); break
    for name in TOOLS: copy(source/name, target/name)
    while pending:
        destination = pending.pop(); original = originals[destination]
        linked = subprocess.check_output(['otool', '-L', str(original)], text=True)
        dependencies = [line.strip().split(' (compatibility')[0] for line in linked.splitlines()[1:]]
        load = subprocess.check_output(['otool', '-l', str(original)], text=True)
        rpaths = re.findall(r'cmd LC_RPATH\n.*?\n\s*path (.*?) \(offset', load)
        args = ['install_name_tool']
        if destination.parent == libs: args += ['-id', '@rpath/'+destination.name]
        for dep in dependencies:
            if dep.startswith(('/System/', '/usr/lib/')): continue
            if destination.parent == libs and dep in (str(original), '@rpath/'+destination.name): continue
            if dep.startswith('@rpath/'):
                candidates = [Path(p.replace('@loader_path',str(original.parent)))/dep.removeprefix('@rpath/') for p in rpaths]
                candidates += [source.resolve().parent/'lib'/dep.removeprefix('@rpath/')]
                dependency = next((p for p in candidates if p.exists()), None)
                if dependency is None: raise RuntimeError('Unresolved '+dep+' from '+str(original))
            elif dep.startswith('@loader_path/'):
                dependency = original.parent/dep.removeprefix('@loader_path/')
            elif dep.startswith('/'):
                dependency = Path(dep)
            else: raise RuntimeError('Unresolved library '+dep)
            copy(dependency, libs/dependency.name)
            relative = '@loader_path/'+('lib/' if destination.parent == target else '')+dependency.name
            args += ['-change', dep, relative]
        for path in rpaths:
            if path.startswith(('/opt/homebrew/', '/usr/local/')): args += ['-delete_rpath', path]
        if len(args)>1: run(*args, destination, stderr=subprocess.PIPE)
    for path in receipts:
        folder = target/'licenses'/path.parent.name/path.name; folder.mkdir(parents=True)
        shutil.copy2(path/'INSTALL_RECEIPT.json', folder/'INSTALL_RECEIPT.json')
        for item in path.iterdir():
            if item.is_file() and item.name.upper().startswith(('LICENSE', 'COPYING', 'NOTICE', 'AUTHORS')):
                shutil.copy2(item, folder/item.name)
    (target/'LOCAL-TEST-ONLY.txt').write_text('Tools vendored from this Mac for local evaluation. Not a public release.\n')
    for name in TOOLS:
        run('codesign', '--force', '--sign', '-', target/name, stderr=subprocess.PIPE)
    # Dependent libraries receive final signatures in sign().

def sign(app, identity):
    native = [p for p in app.rglob('*') if macho(p)]
    # Check that no developer-machine libraries leaked into the portable build.
    for path in native:
        linked = subprocess.check_output(['otool', '-L', str(path)], text=True)
        if '/opt/homebrew/' in linked or '/usr/local/' in linked:
            raise SystemExit('Non-portable native dependency: '+str(path)+'\n'+linked)
    print('Signing', len(native), 'native binaries', flush=True)
    def sign_binary(path):
        args = ['--force', '--options', 'runtime', '--sign', identity]
        if identity != '-': args += ['--timestamp']
        entitlements = {}
        if path.name.startswith('python3.11') or path.name == 'node':
            entitlements.update(plistlib.loads((HERE/'runtime.entitlements.plist').read_bytes()))
        # Ad-hoc signatures have no Team ID; local test binaries cannot use the
        # release library-validation rule. Developer ID builds retain validation.
        if identity == '-': entitlements['com.apple.security.cs.disable-library-validation'] = True
        with tempfile.NamedTemporaryFile(suffix='.plist') as entitlements_file:
            if entitlements:
                entitlements_file.write(plistlib.dumps(entitlements)); entitlements_file.flush()
                args += ['--entitlements', entitlements_file.name]
            codesign(*args, path)
    # Individual Mach-O signatures are independent. The enclosing bundle is
    # sealed only after every native file has finished, below.
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(sign_binary, sorted(native, key=lambda p: len(p.parts), reverse=True)))
    # Contents/Resources carries the runtime, not nested .app bundles.
    args = ['--force', '--options', 'runtime', '--sign', identity]
    if identity != '-': args += ['--timestamp']
    with tempfile.NamedTemporaryFile(suffix='.plist') as desktop_entitlements:
        desktop_entitlements.write(plistlib.dumps({'com.apple.security.device.audio-input': True}))
        desktop_entitlements.flush()
        codesign(*args, '--entitlements', desktop_entitlements.name, app)
    run('codesign', '--verify', '--deep', '--strict', app)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path.home()/'Desktop/VDS Shorts Factory Builds')
    parser.add_argument('--python', type=Path, default=Path(sys.executable))
    parser.add_argument('--identity', default='-')
    parser.add_argument('--notary-profile')
    parser.add_argument('--local-tools', type=Path, help='Local-test-only directory with ffmpeg, ffprobe and node')
    parser.add_argument('--media-tools', type=Path, help='Source-accompanied output from build_media_tools.py')
    parser.add_argument('--download-cache', type=Path)
    parser.add_argument('--check-headless', action='store_true', help='Check bundled inference and real media workflow before uploading')
    parser.add_argument('--check-native', action='store_true', help='Include the native startup screen and WebKit in bundle checks')
    parser.add_argument('--image-format', choices=('UDZO','ULMO'), default='ULMO')
    parser.add_argument('--version', default='2.0.7')
    args = parser.parse_args()
    if sys.platform != 'darwin' or os.uname().machine != 'arm64':
        parser.error('This builder currently targets Apple Silicon on macOS.')
    if args.notary_profile and not args.identity.startswith('Developer ID Application:'):
        parser.error('Notarization requires a Developer ID Application identity.')
    if args.notary_profile and args.local_tools:
        parser.error('Public releases require pinned publisher tools, not --local-tools.')
    if args.notary_profile and not args.media_tools:
        parser.error('Distribution builds require source-accompanied --media-tools.')
    args.output = args.output.expanduser().resolve(); args.output.mkdir(parents=True, exist_ok=True)
    cache = (args.download_cache or args.output/'download-cache').expanduser().resolve(); cache.mkdir(parents=True,exist_ok=True)
    runtime_info = json.loads(subprocess.check_output([str(args.python), '-c',
        'import sys,sysconfig,json;print(json.dumps(dict(base=sys.base_prefix,site=sysconfig.get_paths()["purelib"])))'], text=True))
    check_versions = '''
import importlib.metadata as m,json,sys
from pathlib import Path
expected=dict(line.strip().split('==',1) for line in Path(sys.argv[1]).read_text().splitlines() if '==' in line and not line.startswith('#'))
actual={name:m.version(name) for name in expected}
assert actual==expected, 'Build environment differs from requirements-runtime.lock'
assert sys.version_info[:2]==(3,11), 'The bundled runtime must be Python 3.11'
print(json.dumps(actual))
'''
    packages = json.loads(subprocess.check_output([str(args.python), '-c', check_versions, str(ROOT/'backend/requirements-runtime.lock')], text=True))
    with workspace(args.output) as temp:
        stage = Path(temp)
        app = stage/(NAME+'.app'); contents = app/'Contents'; resources = contents/'Resources'
        (contents/'MacOS').mkdir(parents=True); resources.mkdir()
        runtime = resources/'runtime'
        shutil.copytree(runtime_info['base'], runtime, symlinks=True,
            ignore=shutil.ignore_patterns('__pycache__', '*.pyc', 'include', 'libpython*.a'))
        site = runtime/'lib/python3.11/site-packages'
        site.mkdir(parents=True, exist_ok=True)
        shutil.copytree(runtime_info['site'], site, dirs_exist_ok=True, symlinks=True,
            ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
        # Discard developer-specific startup files if a local venv has them.
        for p in site.glob('*.pth'):
            if any(line.startswith('/') or line.startswith('import __editable__') for line in p.read_text().splitlines()):
                raise SystemExit('Non-portable Python startup file: '+str(p))
        code = resources/'app'; code.mkdir()
        for name in ('backend', 'workers'):
            shutil.copytree(ROOT/name, code/name, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
        shutil.copytree(ROOT/'frontend/dist', code/'frontend/dist')
        shutil.copy2(HERE/'server.py', code/'server.py')
        for name in ('LICENSE', 'THIRD_PARTY_NOTICES.md'):
            shutil.copy2(ROOT/name, resources/name)
        # Preserve license texts alongside bundled frontend code, including fonts.
        (resources/'licenses/frontend').mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT/'docs/FRONTEND_LICENSES.md', resources/'licenses/frontend')
        modules = ROOT/'frontend/node_modules'
        for directory, folders, files in os.walk(modules):
            folders[:] = [name for name in folders if name not in ('.bin', '.cache', '.vite')]
            for filename in files:
                if filename.upper().startswith(('LICENSE', 'COPYING', 'NOTICE')):
                    source = Path(directory)/filename
                    target = resources/'licenses/frontend'/source.relative_to(modules)
                    target.parent.mkdir(parents=True, exist_ok=True); shutil.copy2(source, target)
        shutil.copy2(ROOT/'backend/requirements-runtime.lock', resources/'requirements-runtime.lock')
        if args.local_tools: local_tools(resources/'tools', args.local_tools)
        else: tools(resources/'tools', cache, args.media_tools)
        if args.media_tools: opencv_media(site,args.media_tools,resources)
        python_notices(site,resources)
        spec = importlib.util.spec_from_file_location('build_app', ROOT/'scripts/build_app.py')
        icons = importlib.util.module_from_spec(spec); spec.loader.exec_module(icons)
        icons.draw_icon(stage/'icon.png'); icons.make_icns(stage/'icon.png', resources/'Factory.icns')
        minimum = (13, 0)
        for path in resources.rglob('*'):
            if macho(path):
                build_info = subprocess.check_output(['xcrun', 'vtool', '-show-build', str(path)], text=True)
                for version in re.findall(r'\bminos (\d+(?:\.\d+)+)', build_info):
                    minimum = max(minimum, tuple(map(int, version.split('.'))))
        minimum_version = '.'.join(map(str, minimum))
        print('Minimum macOS required by bundled binaries:', minimum_version, flush=True)
        if args.local_tools:
            # Local evaluation is explicitly limited to the tested build machine.
            # Some Homebrew dylibs advertise a future deployment target. Never
            # infer public compatibility from this local-only evaluation build.
            minimum_version = platform.mac_ver()[0]
            print('Local evaluation only, on this Mac:', minimum_version, flush=True)
        info = {'CFBundleIdentifier': 'com.vdsshortsfactory.desktop', 'CFBundleName': NAME,
            'CFBundleDisplayName': NAME, 'CFBundleExecutable': 'ShortsFactory', 'CFBundlePackageType': 'APPL',
            'CFBundleShortVersionString': args.version, 'CFBundleVersion': args.version,
            'CFBundleIconFile': 'Factory', 'LSMinimumSystemVersion': minimum_version,
            'NSHighResolutionCapable': True, 'NSSupportsAutomaticTermination': False,
            'NSMicrophoneUsageDescription': 'Record a voice sample for local VoxCPM2 narration in Montage.',
            'NSAppTransportSecurity': {'NSAllowsLocalNetworking': True},
            'NSHumanReadableCopyright': '© 2026 VDS Shorts Factory by Uladzislau Dudarau'}
        (contents/'Info.plist').write_bytes(plistlib.dumps(info))
        (resources/'BUILD.json').write_text(json.dumps(dict(version=args.version,architecture='arm64',
            minimum_macos=minimum_version,local_test=not bool(args.notary_profile),
            local_tools=bool(args.local_tools),packages=packages),indent=2)+'\n')
        run('xcrun', 'swiftc', '-O', '-target', 'arm64-apple-macosx13.0', '-framework', 'Cocoa',
            '-framework', 'WebKit', '-framework', 'AVFoundation', HERE/'Desktop.swift', HERE/'PreviewVoice.swift', HERE/'WindowControls.swift',
            '-o', contents/'MacOS/ShortsFactory')
        # Do not package broken/absolute symlinks from the build machine.
        for p in app.rglob('*'):
            if p.is_symlink() and (not p.resolve().is_relative_to(app.resolve()) or not p.exists()):
                raise SystemExit('Non-portable symlink: '+str(p)+' -> '+os.readlink(p))
        sign(app, args.identity)
        tag = '' if args.notary_profile else '-local-test'
        output_app = args.output/(NAME+tag+'.app')
        if output_app.exists(): shutil.rmtree(output_app)
        shutil.copytree(app, output_app, symlinks=True)
        if args.check_headless or args.check_native:
            run(args.python, HERE/'check.py', output_app, *([] if args.check_native else ['--headless']), '--report-dir', args.output/'qa', '--regression-root', ROOT)
        dmg = args.output/f'VDS-Shorts-Factory-{args.version}-macOS-arm64{tag}.dmg'
        # Keep the image clean: .app + Applications shortcut, no build sources/cache.
        image_root = stage/'image'; image_root.mkdir()
        shutil.move(str(app), image_root/app.name)
        (image_root/'Applications').symlink_to('/Applications')
        run('hdiutil', 'create', '-volname', NAME, '-srcfolder', image_root, '-format', args.image_format, '-ov', dmg)
        if args.notary_profile:
            codesign('--sign', args.identity, '--timestamp', dmg)
            print('Uploading final candidate to Apple notarization; this may take time on a slow connection.',flush=True)
            run('xcrun', 'notarytool', 'submit', dmg, '--keychain-profile', args.notary_profile, '--wait', '--output-format', 'json',
                stdout=(args.output/'notarization.json').open('w'))
            status = json.loads((args.output/'notarization.json').read_text())
            if status.get('status') != 'Accepted': raise SystemExit('Apple notarization did not accept this build. See notarization.json.')
            run('xcrun', 'stapler', 'staple', dmg)
            run('xcrun', 'stapler', 'staple', output_app)
            run('xcrun', 'stapler', 'validate', dmg)
            run('spctl', '--assess', '--type', 'execute', '--verbose=2', output_app)
        digest = hashlib.sha256(dmg.read_bytes()).hexdigest()
        dmg.with_suffix('.dmg.sha256').write_text(digest+'  '+dmg.name+'\n')
        print(json.dumps({'app': str(output_app), 'dmg': str(dmg), 'bytes': dmg.stat().st_size,
            'sha256': digest, 'notarized': bool(args.notary_profile), 'published': False}, indent=2))

if __name__ == '__main__': main()
