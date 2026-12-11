"""The installers touch only the studio's own files: install.sh on macOS and Linux, install.ps1 on Windows.

Every scenario runs the real installer on a temporary folder in its files-only mode (nothing is downloaded) and checks
that control files the studio does not own survive installation, update, uninstall and purge, including behind
symbolic links and Windows junctions."""
import os
import re
import shutil
import stat
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
WINDOWS = sys.platform == 'win32'
MARKER = '.vds-shorts-factory'


def shells():
    if WINDOWS:   # Windows PowerShell 5.1 is what `irm … | iex` usually runs in; PowerShell 7 where present
        return ['powershell.exe'] + (['pwsh'] if shutil.which('pwsh') else [])
    return ['/bin/bash' if Path('/bin/bash').exists() else 'bash']   # macOS: the system bash 3.2 users pipe into


@pytest.fixture(params=shells())
def shell(request):
    return request.param


def run(shell, home, source, action=None, **env_extra):
    env = dict(os.environ)
    if 'powershell' in shell or 'pwsh' in shell:
        env.pop('VDS_ACTION', None)
        env.update(VDS_HOME=str(home), VDS_SOURCE=str(source), VDS_FILES_ONLY='1', **env_extra)
        if action:
            env['VDS_ACTION'] = action
        command = [shell, '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', str(ROOT / 'install.ps1')]
    else:
        env.update(SHORTS_FACTORY_HOME=str(home), SHORTS_FACTORY_SOURCE=str(source), SHORTS_FACTORY_FILES_ONLY='1',
                   LC_ALL='C.UTF-8' if sys.platform.startswith('linux') else 'en_US.UTF-8', **env_extra)
        command = [shell, str(ROOT / 'install.sh')] + {None: [], 'uninstall': ['--uninstall'],
                                                        'purge': ['--uninstall', '--purge']}[action]
    result = subprocess.run(command, env=env, capture_output=True, text=True, encoding='utf-8', errors='replace',
                            timeout=300)
    result.log = result.stdout + result.stderr
    return result


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding='utf-8')


def link_dir(link, target):
    if WINDOWS:
        subprocess.run(['cmd', '/c', 'mklink', '/J', str(link), str(target)], check=True, capture_output=True)
    else:
        os.symlink(target, link, target_is_directory=True)


def is_link(path):
    if os.path.islink(path):
        return True
    return WINDOWS and bool(os.lstat(path).st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def snapshot(top):
    """Every entry under top, links not followed: relative path → file content, link target or 'dir'."""
    found = {}

    def walk(folder):
        for entry in os.scandir(folder):
            name = os.path.relpath(entry.path, top)
            if is_link(entry.path):
                found[name] = 'link to ' + os.path.realpath(entry.path)
            elif entry.is_dir(follow_symlinks=False):
                found[name] = 'dir'
                walk(entry.path)
            else:
                found[name] = Path(entry.path).read_bytes()
    walk(top)
    return found


def make_source(tmp_path, version='9.9.9'):
    source = tmp_path / 'source'
    write(source / 'backend/main.py', 'app = None\n')
    write(source / 'backend/config.py', f"APP_VERSION = '{version}'\n")
    write(source / 'frontend/dist/index.html', '<title>VDS Shorts Factory</title>\n')
    write(source / 'scripts/launcher.py', '# launcher\n')
    write(source / 'docs/USER_GUIDE.md', 'guide\n')
    write(source / 'README.md', f'VDS Shorts Factory {version}\n')
    return source


def add_projects(home):
    """The user's videos, projects and keys."""
    write(home / 'data/sources/clip.mp4', 'my video')
    write(home / 'database/factory.sqlite3', 'my projects')
    write(home / '.secrets/youtube.json', 'my key')


def add_foreign(home):
    """Files that are not the studio's at all."""
    write(home / 'my-notes.txt', 'mine')
    write(home / 'Exports/final.mp4', 'mine too')


def installed_version(home):
    return (home / 'backend/config.py').read_text(encoding='utf-8')


def assert_projects(home):
    assert (home / 'data/sources/clip.mp4').read_text() == 'my video'
    assert (home / 'database/factory.sqlite3').read_text() == 'my projects'
    assert (home / '.secrets/youtube.json').read_text() == 'my key'


def assert_foreign(home):
    assert (home / 'my-notes.txt').read_text() == 'mine'
    assert (home / 'Exports/final.mp4').read_text() == 'mine too'


def listed_names(script):
    text = (ROOT / script).read_text(encoding='utf-8-sig')
    if script.endswith('.sh'):
        return set(re.search(r'PROGRAM_NAMES=\((.*?)\)', text, re.S)[1].split())
    return set(re.findall(r"'([^']+)'", re.search(r'\$ProgramNames = @\((.*?)\)', text, re.S)[1]))


def test_installers_know_every_top_level_name_of_the_program():
    tracked = subprocess.run(['git', 'ls-files'], cwd=ROOT, capture_output=True, text=True, check=True).stdout
    top = {line.split('/')[0] for line in tracked.splitlines() if line}
    assert top <= listed_names('install.sh'), 'add new top-level names to PROGRAM_NAMES in install.sh'
    assert top <= listed_names('install.ps1'), 'add new top-level names to $ProgramNames in install.ps1'
    assert listed_names('install.sh') == listed_names('install.ps1')


def test_clean_install_into_a_new_or_empty_folder(shell, tmp_path):
    source = make_source(tmp_path)
    for home in (tmp_path / 'new' / 'VDS Shorts Factory', tmp_path / 'empty'):
        if home.name == 'empty':
            home.mkdir()
        result = run(shell, home, source)
        assert result.returncode == 0, result.log
        assert (home / MARKER).read_text().strip() == 'VDS Shorts Factory installation'
        assert "'9.9.9'" in installed_version(home)
        assert (home / 'frontend/dist/index.html').is_file()


def test_a_foreign_folder_is_never_changed(shell, tmp_path):
    source = make_source(tmp_path)
    home = tmp_path / 'Documents'
    write(home / 'photo.jpg', 'family')
    write(home / 'Work/plan.txt', 'plan')
    write(home / 'docs/readme.txt', 'a folder name the program also uses')
    before = snapshot(home)
    for action in (None, 'uninstall', 'purge'):
        result = run(shell, home, source, action)
        assert result.returncode != 0, result.log
        assert snapshot(home) == before, action
    assert ('SHORTS_FACTORY_HOME' in result.log) or ('VDS_HOME' in result.log)


def test_a_source_checkout_is_not_mistaken_for_an_installation(shell, tmp_path):
    source = make_source(tmp_path)
    checkout = tmp_path / 'checkout'
    shutil.copytree(source, checkout)
    write(checkout / 'scripts/launcher.py', '# launcher\n')
    write(checkout / '.git/HEAD', 'ref: refs/heads/main\n')
    write(checkout / 'backend/work_in_progress.py', 'unsaved work')
    before = snapshot(checkout)
    for action in (None, 'purge'):
        assert run(shell, checkout, source, action).returncode != 0
        assert snapshot(checkout) == before


def test_update_of_an_installation_made_before_the_marker(shell, tmp_path):
    source = make_source(tmp_path)
    home = tmp_path / 'old'
    write(home / 'backend/main.py', 'old\n')
    write(home / 'backend/config.py', "APP_VERSION = '2.0.2'\n")
    write(home / 'backend/obsolete.py', 'no longer shipped\n')
    write(home / 'frontend/dist/index.html', 'old\n')
    write(home / 'scripts/launcher.py', 'old\n')
    write(home / 'stop.command', 'old\n')
    write(home / '.venv/marker.txt', 'installed python')
    add_projects(home)
    add_foreign(home)
    result = run(shell, home, source)
    assert result.returncode == 0, result.log
    assert "'9.9.9'" in installed_version(home)
    assert not (home / 'backend/obsolete.py').exists() and not (home / 'stop.command').exists()
    assert (home / MARKER).is_file()
    assert (home / '.venv/marker.txt').read_text() == 'installed python'
    assert_projects(home)
    assert_foreign(home)


def test_foreign_files_inside_an_installation_survive_update_and_both_uninstalls(shell, tmp_path):
    home = tmp_path / 'home'
    assert run(shell, home, make_source(tmp_path, '1.0.0')).returncode == 0
    add_projects(home)
    add_foreign(home)
    shutil.rmtree(tmp_path / 'source')
    assert run(shell, home, make_source(tmp_path, '2.0.0')).returncode == 0
    assert "'2.0.0'" in installed_version(home)
    assert_projects(home)
    assert_foreign(home)

    result = run(shell, home, tmp_path / 'source', 'uninstall')
    assert result.returncode == 0, result.log
    assert not (home / 'backend').exists() and not (home / 'frontend').exists()
    assert_projects(home)
    assert_foreign(home)
    assert run(shell, home, tmp_path / 'source').returncode == 0   # a reinstall picks the projects up again
    assert_projects(home)

    result = run(shell, home, tmp_path / 'source', 'purge')
    assert result.returncode == 0, result.log
    for name in ('backend', 'frontend', 'data', 'database', '.secrets', MARKER):
        assert not (home / name).exists(), name
    assert_foreign(home)


def test_purge_of_a_clean_installation_removes_its_folder(shell, tmp_path):
    home = tmp_path / 'home'
    source = make_source(tmp_path)
    assert run(shell, home, source).returncode == 0
    add_projects(home)
    result = run(shell, home, source, 'purge')
    assert result.returncode == 0, result.log
    assert not home.exists()


def test_links_and_junctions_are_never_followed(shell, tmp_path):
    source = make_source(tmp_path)
    outside = tmp_path / 'outside'
    for name in ('shared', 'data-drive', 'cache'):
        write(outside / name / 'keep.txt', f'{name} stays')
    expected = snapshot(outside)
    home = tmp_path / 'home'
    assert run(shell, home, source).returncode == 0
    link_dir(home / 'Shared', outside / 'shared')        # the user's own link next to the program
    link_dir(home / 'data', outside / 'data-drive')      # videos moved to another drive
    link_dir(home / 'backend' / 'cache', outside / 'cache')   # a link inside a program folder
    write(home / 'database/factory.sqlite3', 'my projects')

    assert run(shell, home, source).returncode == 0
    assert snapshot(outside) == expected
    assert is_link(home / 'Shared') and is_link(home / 'data')

    assert run(shell, home, source, 'uninstall').returncode == 0
    assert snapshot(outside) == expected
    assert is_link(home / 'Shared') and is_link(home / 'data')

    result = run(shell, home, source, 'purge')
    assert result.returncode == 0, result.log
    assert snapshot(outside) == expected
    assert is_link(home / 'Shared')          # not the studio's: left alone
    assert not os.path.lexists(home / 'data')   # the studio's link is gone, the drive's files are not


def test_a_home_path_that_is_a_link(shell, tmp_path):
    source = make_source(tmp_path)
    real = tmp_path / 'real'
    real.mkdir()
    home = tmp_path / 'home-link'
    link_dir(home, real)
    assert run(shell, home, source).returncode == 0
    assert (real / MARKER).is_file() and (real / 'backend/main.py').is_file()
    assert run(shell, home, source, 'purge').returncode == 0
    assert not real.exists() and not os.path.lexists(home)

    other = tmp_path / 'other'
    write(other / 'photo.jpg', 'family')
    link_dir(tmp_path / 'other-link', other)
    before = snapshot(other)
    assert run(shell, tmp_path / 'other-link', source).returncode != 0
    assert snapshot(other) == before


def test_a_folder_with_only_the_studios_projects_is_adopted(shell, tmp_path):
    """The Mac app keeps its projects in the same folder; an older uninstall left only the projects behind."""
    home = tmp_path / 'projects-only'
    add_projects(home)
    result = run(shell, home, make_source(tmp_path))
    assert result.returncode == 0, result.log
    assert_projects(home)
    assert (home / 'backend/main.py').is_file()


def test_the_home_folder_itself_is_refused(shell, tmp_path):
    profile = tmp_path / 'profile'   # it even looks like a projects-only folder: refused anyway
    write(profile / 'data/todo.txt', 'mine')
    write(profile / 'database/factory.sqlite3', 'looks like ours, but it is the home folder')
    before = snapshot(profile)
    extra = {'USERPROFILE': str(profile)} if WINDOWS else {'HOME': str(profile)}
    assert run(shell, profile, make_source(tmp_path), **extra).returncode != 0
    after = snapshot(profile)
    if WINDOWS:   # PowerShell itself caches its startup data in the profile's AppData
        after = {name: value for name, value in after.items() if name.split(os.sep)[0] != 'AppData'}
    assert after == before
