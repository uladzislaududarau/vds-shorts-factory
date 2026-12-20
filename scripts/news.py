#!/usr/bin/env python3
"""Send news to everyone who has the app open (version 2.0.6 and newer).

    python3 scripts/news.py add --title "Новая функция" --text "Что появилось и где найти"   # in the bell
    python3 scripts/news.py add --popup --title "…" --text "…" --link https://shorts-factory.xyz --days 14
    python3 scripts/news.py list
    python3 scripts/news.py remove ID

The news live in announcements.json on the `news` branch of the public GitHub repository (created by the first
`add`), so publishing does not touch the program's code or the website. Needs the GitHub CLI (`gh auth login`).
Open apps pick a change up within about 15 minutes.
"""

import argparse
import base64
import json
import secrets
import subprocess
import sys
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.news_format import MAX_BYTES, MAX_ITEMS, PLATFORMS, parse_item  # noqa: E402

REPO = 'uladzislaududarau/vds-shorts-factory'
BRANCH = 'news'
FILE = 'announcements.json'


def gh(method, path, body=None, missing_ok=False):
    command = ['gh', 'api', '-X', method, f'repos/{REPO}/{path}']
    if body is not None:
        command += ['--input', '-']
    done = subprocess.run(command, input=json.dumps(body) if body is not None else None, capture_output=True, text=True)
    if done.returncode:
        if missing_ok and 'HTTP 404' in done.stderr:
            return None
        sys.exit(f'GitHub не принял запрос: {done.stderr.strip()}')
    return json.loads(done.stdout)


def git_identity():
    """The repository's own noreply address: the file history is public."""
    def read(key):
        return subprocess.run(['git', '-C', str(ROOT), 'config', key], capture_output=True, text=True).stdout.strip()
    name, email = read('user.name'), read('user.email')
    if not name or not email.endswith('users.noreply.github.com'):
        sys.exit('В этом репозитории не настроен noreply-адрес GitHub (git config user.email).')
    return {'name': name, 'email': email}


def load():
    found = gh('GET', f'contents/{FILE}?ref={BRANCH}', missing_ok=True)
    if not found:
        return [], None
    data = json.loads(base64.b64decode(found['content']))
    return data.get('news', []), found['sha']


def save(news, sha, message):
    text = json.dumps({'news': news}, ensure_ascii=False, indent=2) + '\n'
    if len(text.encode()) > MAX_BYTES:
        sys.exit('Список новостей стал слишком большим: удалите старые (remove ID).')
    who = git_identity()
    if sha or gh('GET', f'git/ref/heads/{BRANCH}', missing_ok=True):
        body = {'message': message, 'branch': BRANCH, 'content': base64.b64encode(text.encode()).decode(),
                'author': who, 'committer': who}
        if sha:
            body['sha'] = sha
        gh('PUT', f'contents/{FILE}', body)
        return
    # First news: an empty-history branch holding only this file, so no program code and no CI run with it.
    tree = gh('POST', 'git/trees', {'tree': [{'path': FILE, 'mode': '100644', 'type': 'blob', 'content': text}]})
    commit = gh('POST', 'git/commits', {'message': message, 'tree': tree['sha'], 'parents': [],
                                        'author': who, 'committer': who})
    gh('POST', 'git/refs', {'ref': f'refs/heads/{BRANCH}', 'sha': commit['sha']})


def confirm(question, yes):
    if not yes and input(f'{question} [y/N] ').strip().lower() not in ('y', 'yes', 'д', 'да'):
        sys.exit('Отменено, ничего не отправлено.')


def build(args):
    if args.file:
        item = json.loads(Path(args.file).read_text(encoding='utf-8'))
    else:
        if not args.title or not args.text:
            sys.exit('Нужны --title и --text (или --file с готовой новостью).')
        item = {'title': {'ru': args.title}, 'text': {'ru': args.text}}
        # Without an English version, every other language would see the Russian text.
        if args.title_en:
            item['title']['en'] = args.title_en
        if args.text_en:
            item['text']['en'] = args.text_en
    item.setdefault('id', f'{date.today().isoformat()}-{secrets.token_hex(3)}')
    if args.popup:
        item['style'] = 'popup'
    if args.link:
        item['link'] = args.link
    if args.days:
        item['until'] = (date.today() + timedelta(days=args.days)).isoformat()
    if args.platform:
        item['platforms'] = args.platform
    if args.min_version:
        item['min_version'] = args.min_version
    try:
        parse_item(item)
    except (ValueError, TypeError) as error:
        sys.exit(f'Новость не принята: {error}')
    return item


def main():
    parser = argparse.ArgumentParser(description='Новости в приложении VDS Shorts Factory.')
    commands = parser.add_subparsers(dest='command', required=True)
    add = commands.add_parser('add', help='отправить новость всем')
    add.add_argument('--title')
    add.add_argument('--text')
    add.add_argument('--title-en')
    add.add_argument('--text-en')
    add.add_argument('--file', help='JSON одной новости, например с переводами на все языки')
    add.add_argument('--popup', action='store_true', help='ещё и окно, которое выскакивает по центру (по умолчанию — только в колокольчике)')
    add.add_argument('--link', help='кнопка «Подробнее»')
    add.add_argument('--days', type=int, default=30, help='через сколько дней перестать показывать (0 — не перестать)')
    add.add_argument('--platform', action='append', choices=PLATFORMS)
    add.add_argument('--min-version')
    add.add_argument('--yes', action='store_true', help='не переспрашивать')
    commands.add_parser('list', help='что сейчас опубликовано')
    remove = commands.add_parser('remove', help='убрать новость')
    remove.add_argument('id')
    remove.add_argument('--yes', action='store_true')
    args = parser.parse_args()

    if args.command == 'add':
        item = build(args)
        news, sha = load()
        if any(entry.get('id') == item['id'] for entry in news):
            sys.exit(f'Новость с id «{item["id"]}» уже есть.')
        print(json.dumps(item, ensure_ascii=False, indent=2))
        confirm('Отправить это всем пользователям приложения?', args.yes)
        # Newest first; entries past the limit the app reads drop off the end.
        save([item, *news][:MAX_ITEMS], sha, f'News: {item["id"]}')
        print(f'Отправлено. Отозвать: python3 scripts/news.py remove {item["id"]}')
    elif args.command == 'list':
        news, _ = load()
        for entry in news:
            title = entry.get('title', {})
            print(f'{entry.get("id")}  до {entry.get("until", "—")}  {entry.get("style", "card")}  {title.get("ru") or title.get("en")}')
        if not news:
            print('Новостей нет.')
    else:
        news, sha = load()
        rest = [entry for entry in news if entry.get('id') != args.id]
        if len(rest) == len(news):
            sys.exit('Нет новости с таким id.')
        confirm(f'Убрать «{args.id}»?', args.yes)
        save(rest, sha, f'News: remove {args.id}')
        print('Убрано. Уже закрытые или открытые на экране карточки это не меняет.')


if __name__ == '__main__':
    main()
