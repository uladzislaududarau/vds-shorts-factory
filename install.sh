#!/bin/bash
# VDS Shorts Factory — установка, обновление и удаление на macOS (Apple Silicon и Intel) и Linux (x86_64 и ARM64).
#
#   Установить или обновить:  curl -fsSL https://raw.githubusercontent.com/uladzislaududarau/vds-shorts-factory/main/install.sh | bash
#   Удалить (видео, проекты и ключи сохраняются):  ... | bash -s -- --uninstall
#   Удалить полностью, вместе с видео и проектами:  ... | bash -s -- --uninstall --purge
#
# Ставит всё в папку пользователя: свой Python, библиотеки, FFmpeg и Node.js.
# Homebrew, Xcode, apt и права администратора не нужны.
# Своя папка — SHORTS_FACTORY_HOME. Установщик ставит только в новую или пустую папку либо обновляет свою установку
# и меняет лишь файлы программы: чужие файлы, в том числе за ссылками, не трогает.
set -euo pipefail

REPO="${SHORTS_FACTORY_REPO:-uladzislaududarau/vds-shorts-factory}"
BRANCH="${SHORTS_FACTORY_BRANCH:-main}"
SOURCE="${SHORTS_FACTORY_SOURCE:-}"        # локальная папка с кодом вместо GitHub (для проверки установщика)
NEED_FREE_GB=4
NODE_VERSION="v26.13.1"
UV_VERSION="0.13.8"                           # the same uv as install.ps1
FFMPEG_BASE="https://ffmpeg.martin-riedl.de/download"

say()  { printf '\n\033[1m%s\033[0m\n' "$*"; }
info() { printf '   %s\n' "$*"; }
fail() { printf '\n\033[31mОшибка: %s\033[0m\n' "$*" >&2; exit 1; }

# ---- платформа: зафиксированные сборки FFmpeg 9.1 / Node.js / uv и их SHA-256 (опубликованы производителями)
case "$(uname -s)" in
  Darwin)
    OS=macos
    if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = "1" ]; then ARCH=arm64; else ARCH=x64; fi
    APP_HOME="${SHORTS_FACTORY_HOME:-$HOME/Library/Application Support/VDS Shorts Factory}" ;;
  Linux)
    OS=linux
    case "$(uname -m)" in x86_64|amd64) ARCH=x64 ;; aarch64|arm64) ARCH=arm64 ;; *) fail "процессор $(uname -m) не поддерживается." ;; esac
    APP_HOME="${SHORTS_FACTORY_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/vds-shorts-factory}" ;;
  *) fail "этот установщик для macOS и Linux. Для Windows используйте install.ps1." ;;
esac
case "$OS-$ARCH" in
  macos-arm64) FFMPEG_DIR=macos/arm64/1795207104_9.1
    FFMPEG_SHA=1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1; FFPROBE_SHA=6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd
    NODE_NAME=darwin-arm64; NODE_SHA=aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735
    UV_NAME=uv-aarch64-apple-darwin; UV_SHA=6b71028a6b904f2ae3340ef52e595512de807d06c0a20eaef2f692581b246558 ;;
  macos-x64) FFMPEG_DIR=macos/amd64/1795212433_9.1
    FFMPEG_SHA=35b3d82cccc2c1d644d49d15f5e57eb913a08ef68f798042c90eecec62c51f1e; FFPROBE_SHA=41ca7b7cba7992e33f1da3f1bf54db8ec103a4d387b1bfac3162062e8b1074ad
    NODE_NAME=darwin-x64; NODE_SHA=82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f
    UV_NAME=uv-x86_64-apple-darwin; UV_SHA=a04c2ffeac28b2003a2c13caf538ab425fcd7def3e4a41571f4a8fb370a66af3 ;;
  linux-x64) FFMPEG_DIR=linux/amd64/1795205506_9.1
    FFMPEG_SHA=707d4fa675932cc310e39e1506ac9224049786119689e345fed1c453a8a0896e; FFPROBE_SHA=5e4c53c9c86d6371027efa83d62c2cea00e02ded0234d8cc952d06c9259e4b33
    NODE_NAME=linux-x64; NODE_SHA=518674de2b621728a5e4486f5fb3b7d2900bb3cc4aa97969edaa463db99f9778
    UV_NAME=uv-x86_64-unknown-linux-gnu; UV_SHA=5acfd9177cfecf0bf87578f059728215ccc884388988f55f7a65041b57387d91 ;;
  linux-arm64) FFMPEG_DIR=linux/arm64/1795204341_9.1
    FFMPEG_SHA=e42242dd20b01cf9fe6cff1902b6e5e72be07c2b551d95abc8f332cdb0ff7d86; FFPROBE_SHA=a1561aa2136bce9f51dac9b13be4480466a3031f82907d551619dcdc3b867ccc
    NODE_NAME=linux-arm64; NODE_SHA=80a330b35415382878df18d41afbd106ea89bfb3be0087d6608e289a14c5cc7d
    UV_NAME=uv-aarch64-unknown-linux-gnu; UV_SHA=74f2f5c6024d397481db228db8fc25eed420db192243f88438c118e7e013e585 ;;
esac
# Apple Silicon: MLX Whisper on the GPU. Everything else: faster-whisper on the CPU.
case "$OS-$ARCH" in
  macos-arm64) LOCK=backend/requirements-runtime.lock; SPEECH=mlx_whisper ;;
  macos-x64)   LOCK=backend/requirements-macos-intel.lock; SPEECH=faster_whisper ;;
  *)           LOCK=backend/requirements-portable.lock; SPEECH=faster_whisper ;;
esac
PY="$APP_HOME/.venv/bin/python"

# ---- whose folder is it: the installer only ever touches what the studio itself put there
# Everything the studio has ever shipped at the top of its folder (tests/test_installers.py keeps this in sync).
PROGRAM_NAMES=(.env.example .github .gitignore LICENSE README.md THIRD_PARTY_NOTICES.md backend docs doctor.command
               frontend install.ps1 install.sh pytest.ini scripts start.command stop.command tests workers)
RUNTIME_NAMES=(.venv .tools .run)            # Python, FFmpeg, Node.js and logs: the installer rebuilds them
DATA_NAMES=(data database .secrets)          # videos, projects and keys
NEUTRAL_NAMES=(.DS_Store)                    # Finder adds it to any folder it opens
MARKER=.vds-shorts-factory                   # written into every folder the installer owns
MARKER_TEXT="VDS Shorts Factory installation"
shopt -s dotglob nullglob                    # "$dir"/* also lists hidden entries, and nothing when the folder is empty

listed() {  # name candidates...
  local name="$1" item; shift
  for item in "$@"; do [ "$item" = "$name" ] && return 0; done
  return 1
}
plain_file() { [ -f "$1" ] && [ ! -L "$1" ]; }
plain_dir()  { [ -d "$1" ] && [ ! -L "$1" ]; }

# Sets REAL, the folder the path really leads to (links resolved), and HOME_STATE:
#   missing / empty — a new installation; owned — has our marker; legacy — installed before the marker existed;
#   data — only the studio's videos and projects (the Mac app's folder, or one left by an older uninstall);
#   foreign — anything else, which the installer never changes.
inspect_home() {
  local path="$APP_HOME" rest="" entry name any=0 foreign=0 home_real
  WHY="не пуста, и не похоже, что в ней установлен VDS Shorts Factory"
  if [ -L "$path" ] && [ ! -e "$path" ]; then REAL="$path"; HOME_STATE=foreign; WHY="— ссылка, которая никуда не ведёт"; return; fi
  if [ -e "$path" ] && [ ! -d "$path" ]; then REAL="$path"; HOME_STATE=foreign; WHY="— это файл, а не папка"; return; fi
  if [ ! -e "$path" ]; then
    while [ ! -d "$path" ]; do rest="/$(basename "$path")$rest"; path="$(dirname "$path")"; done
    REAL="$(cd "$path" 2>/dev/null && pwd -P)" || fail "нет доступа к папке «${path}»."
    REAL="${REAL%/}$rest"; HOME_STATE=missing; return
  fi
  REAL="$(cd "$path" 2>/dev/null && pwd -P)" || fail "нет доступа к папке «${APP_HOME}»."
  for entry in "$REAL"/*; do
    name="${entry##*/}"
    listed "$name" "${NEUTRAL_NAMES[@]}" && continue
    any=1
    listed "$name" "${PROGRAM_NAMES[@]}" "${RUNTIME_NAMES[@]}" "${DATA_NAMES[@]}" "$MARKER" || foreign=1
  done
  if [ "$any" = 0 ]; then HOME_STATE=empty
  elif plain_file "$REAL/$MARKER" && [ "$(head -n 1 "$REAL/$MARKER" 2>/dev/null)" = "$MARKER_TEXT" ]; then HOME_STATE=owned
  # An installation from before the marker: the program's own files are all there, and it is not a source checkout.
  elif [ ! -e "$REAL/.git" ] && [ ! -L "$REAL/.git" ] && plain_dir "$REAL/backend" && plain_dir "$REAL/frontend" \
       && plain_dir "$REAL/scripts" && plain_file "$REAL/backend/main.py" && plain_file "$REAL/scripts/launcher.py" \
       && plain_file "$REAL/frontend/dist/index.html" && plain_file "$REAL/backend/config.py" \
       && grep -q '^APP_VERSION' "$REAL/backend/config.py"; then HOME_STATE=legacy
  elif [ "$foreign" = 0 ] && plain_dir "$REAL/database" && plain_file "$REAL/database/factory.sqlite3"; then HOME_STATE=data
  else HOME_STATE=foreign; fi
  home_real="$(cd "$HOME" 2>/dev/null && pwd -P || printf '%s' "$HOME")"
  if [ "$REAL" = / ] || [ "$REAL" = "$home_real" ]; then HOME_STATE=foreign; WHY="— это корень диска или домашняя папка"; fi
}

refuse() {  # install | uninstall — stops before the first change
  printf '\n\033[31mОшибка: папка «%s» %s.\033[0m\n' "$REAL" "$WHY" >&2
  [ "$APP_HOME" = "$REAL" ] || info "Путь «${APP_HOME}» ведёт в эту папку."
  info "Чтобы не задеть чужие файлы, ничего не изменено."
  if [ "$1" = install ]; then
    info "Установите программу в новую или пустую папку, например:"
    info "  curl -fsSL https://raw.githubusercontent.com/$REPO/main/install.sh | SHORTS_FACTORY_HOME=\"\$HOME/VDS Shorts Factory\" bash"
    [ -n "${SHORTS_FACTORY_HOME:-}" ] || info "Или переименуйте эту папку и запустите команду ещё раз."
  else
    info "Если программа установлена в другую папку, укажите её в SHORTS_FACTORY_HOME."
  fi
  exit 1
}

remove_names() {  # names... — a link is removed itself, never the folder it points to
  local name
  for name in "$@"; do rm -rf -- "${APP_HOME:?}/$name"; done
}

write_marker() { rm -f -- "${APP_HOME:?}/$MARKER"; printf '%s\n' "$MARKER_TEXT" > "$APP_HOME/$MARKER"; }

place_program() {  # code folder — replaces only the program's own files
  mkdir -p "$APP_HOME"
  write_marker   # first, so that an interrupted installation is still recognised as ours
  local name
  for name in "${PROGRAM_NAMES[@]}"; do
    remove_names "$name"
    if [ -e "$1/$name" ]; then cp -R "$1/$name" "$APP_HOME/$name"; fi
  done
}

download() {  # url target [sha256]
  local tries=0
  until curl -fL --progress-bar --retry 3 --connect-timeout 20 -C - -o "$2" "$1"; do
    [ $? -eq 33 ] && rm -f "$2"   # the server can't resume (GitHub archives): start this file over
    tries=$((tries + 1)); [ "$tries" -ge 5 ] && fail "не удалось скачать $1. Проверьте интернет и запустите команду ещё раз — загрузка продолжится."
    sleep 3
  done
  if [ -n "${3:-}" ]; then
    local actual; actual="$( (shasum -a 256 "$2" 2>/dev/null || sha256sum "$2") | cut -d' ' -f1)"
    if [ "$actual" != "$3" ]; then rm -f "$2"; fail "контрольная сумма $(basename "$2") не совпала — файл повреждён или подменён. Запустите установку ещё раз."; fi
  fi
}

stop_server() {
  if [ -x "$PY" ] && [ -f "$APP_HOME/scripts/launcher.py" ]; then "$PY" "$APP_HOME/scripts/launcher.py" stop >/dev/null 2>&1 || true; fi
}

remove_shortcuts() {
  if [ "$OS" = linux ]; then
    if [ -x "$PY" ]; then "$PY" "$APP_HOME/scripts/linux_app.py" remove >/dev/null 2>&1 || true; fi
    return
  fi
  local app plist lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
  for app in "/Applications/VDS Shorts Factory.app" "$HOME/Applications/VDS Shorts Factory.app"; do
    plist="$app/Contents/Info.plist"
    # Только наш лаунчер: чужое приложение с тем же именем не трогаем.
    if [ -f "$plist" ] && [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$plist" 2>/dev/null)" = "local.shorts-factory.launcher" ]; then
      "$lsregister" -u "$app" >/dev/null 2>&1 || true
      rm -rf "$app"
    fi
  done
}

uninstall() {  # uninstall | purge
  say "Удаляю VDS Shorts Factory"
  case "$HOME_STATE" in
    missing|empty)
      # The Mac launcher is recognised by its bundle id, so removing it never depends on the folder.
      if [ "$OS" = macos ] && [ -z "${SHORTS_FACTORY_FILES_ONLY:-}" ]; then remove_shortcuts; fi
      info "Папка программы не найдена — удалять нечего."; exit 0 ;;
    owned|legacy|data) ;;
    *) refuse uninstall ;;
  esac
  local given="$APP_HOME" entry left=()
  APP_HOME="$REAL"; PY="$APP_HOME/.venv/bin/python"
  if [ -z "${SHORTS_FACTORY_FILES_ONLY:-}" ]; then stop_server; remove_shortcuts; fi
  remove_names "${PROGRAM_NAMES[@]}" "${RUNTIME_NAMES[@]}"
  if [ "$1" = purge ]; then
    remove_names "${DATA_NAMES[@]}" "$MARKER"
    for entry in "$APP_HOME"/*; do listed "${entry##*/}" "${NEUTRAL_NAMES[@]}" || left+=("${entry##*/}"); done
    if [ "${#left[@]}" -eq 0 ]; then
      remove_names "${NEUTRAL_NAMES[@]}"; rmdir "$APP_HOME"
      if [ -L "$given" ] && [ ! -e "$given" ]; then rm -f -- "$given"; fi
    fi
    info "Удалено полностью, включая видео, проекты и ключи."
    if [ "${#left[@]}" -gt 0 ]; then info "Посторонние файлы не тронуты и остались в папке «${APP_HOME}»:"; info "${left[*]}"; fi
  else
    write_marker   # a reinstall recognises the folder even when other files lie next to the projects
    info "Программа удалена. Видео, проекты и ключи сохранены в:"
    info "$APP_HOME"
    info "Повторная установка подхватит их автоматически."
  fi
  exit 0
}

install_tools() {
  local tools="$APP_HOME/.tools" tmp="$1"
  mkdir -p "$tools/bin"
  if [ -x "$tools/bin/ffmpeg" ] && [ -x "$tools/bin/ffprobe" ]; then
    info "FFmpeg уже установлен."
  elif [ "$OS" = macos ] && [ -x /opt/homebrew/bin/ffmpeg ] && [ -x /opt/homebrew/bin/ffprobe ]; then
    info "Использую FFmpeg из Homebrew."
  else
    info "Скачиваю FFmpeg 9.1 (~60 МБ)…"
    download "$FFMPEG_BASE/$FFMPEG_DIR/ffmpeg.zip" "$tmp/ffmpeg.zip" "$FFMPEG_SHA"
    download "$FFMPEG_BASE/$FFMPEG_DIR/ffprobe.zip" "$tmp/ffprobe.zip" "$FFPROBE_SHA"
    # Python's zipfile instead of unzip, which minimal Linux systems may lack.
    "$PY" -m zipfile -e "$tmp/ffmpeg.zip" "$tools/bin"
    "$PY" -m zipfile -e "$tmp/ffprobe.zip" "$tools/bin"
    chmod +x "$tools/bin/ffmpeg" "$tools/bin/ffprobe"
  fi
  if [ -x "$tools/bin/node" ]; then
    info "Node.js уже установлен."
  elif [ "$OS" = macos ] && [ -x /opt/homebrew/bin/node ]; then
    info "Использую Node.js из Homebrew."
  else
    info "Скачиваю Node.js $NODE_VERSION (~50 МБ) — нужен для загрузки видео с YouTube…"
    local name="node-$NODE_VERSION-$NODE_NAME"
    download "https://nodejs.org/dist/$NODE_VERSION/$name.tar.gz" "$tmp/node.tar.gz" "$NODE_SHA"
    rm -rf "${tools:?}/$name"
    tar -xzf "$tmp/node.tar.gz" -C "$tools"
    ln -sf "../$name/bin/node" "$tools/bin/node"
  fi
  local ffmpeg="$tools/bin/ffmpeg"; [ -x "$ffmpeg" ] || ffmpeg=/opt/homebrew/bin/ffmpeg
  "$ffmpeg" -version >/dev/null 2>&1 || fail "FFmpeg не запускается."
}

main() {
  inspect_home   # before anything runs from, stops in, or changes the folder
  if [ "${1:-}" = "--uninstall" ]; then
    if [ "${2:-}" = "--purge" ]; then uninstall purge; else uninstall uninstall; fi
  fi
  case "$HOME_STATE" in missing|empty|owned|legacy|data) ;; *) refuse install ;; esac
  APP_HOME="$REAL"; PY="$APP_HOME/.venv/bin/python"
  local free_gb
  free_gb=$(( $(df -Pk "$HOME" | awk 'NR==2 {print $4}') / 1024 / 1024 ))
  [ "$free_gb" -ge "$NEED_FREE_GB" ] || fail "мало места на диске: свободно ${free_gb} ГБ, нужно хотя бы ${NEED_FREE_GB} ГБ."

  tmp="$(mktemp -d)"; trap 'rm -rf "${tmp:-}"' EXIT   # global: the EXIT trap runs after main returns
  say "1/5 · Загружаю VDS Shorts Factory"
  mkdir -p "$tmp/code"
  if [ -n "$SOURCE" ]; then
    tar -C "$SOURCE" --exclude=./.git --exclude=./.venv --exclude=./.tools --exclude=./.run --exclude=./.secrets \
        --exclude=./data --exclude=./database --exclude=node_modules --exclude=__pycache__ --exclude=.pytest_cache -cf - . \
      | tar -C "$tmp/code" -xf -
  else
    [ -n "$REPO" ] || fail "в установщике не указан репозиторий GitHub (REPO)."
    download "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" "$tmp/code.tar.gz"
    tar -xzf "$tmp/code.tar.gz" -C "$tmp/code" --strip-components 1 || fail "скачанный архив с кодом повреждён. Запустите установку ещё раз."
  fi
  [ -f "$tmp/code/backend/main.py" ] && [ -f "$tmp/code/frontend/dist/index.html" ] || fail "скачанный код неполный."

  case "$HOME_STATE" in
    owned|legacy) info "Найдена установленная версия — обновляю. Видео и проекты сохранятся."
                  [ -n "${SHORTS_FACTORY_FILES_ONLY:-}" ] || stop_server ;;
    data) info "Найдены видео и проекты VDS Shorts Factory — программа подключит их." ;;
  esac
  # Only the program's own files are replaced: videos, projects, keys, installed tools and other files stay as they are.
  place_program "$tmp/code"
  if [ -n "${SHORTS_FACTORY_FILES_ONLY:-}" ]; then info "Файлы программы на месте: $APP_HOME"; exit 0; fi   # installer tests

  say "2/5 · Устанавливаю Python и библиотеки (первый раз — несколько минут)"
  cd "$APP_HOME"
  mkdir -p .tools
  if [ ! -x .tools/uv ]; then
    # A pinned release checked against its SHA-256, like FFmpeg and Node.js: no script from the internet is run.
    info "Скачиваю установщик Python (uv $UV_VERSION)…"
    download "https://github.com/astral-sh/uv/releases/download/$UV_VERSION/$UV_NAME.tar.gz" "$tmp/uv.tar.gz" "$UV_SHA"
    tar -xzf "$tmp/uv.tar.gz" -C "$tmp"
    cp "$tmp/$UV_NAME/uv" "$tmp/$UV_NAME/uvx" .tools/
    chmod +x .tools/uv .tools/uvx
  fi
  # Few parallel downloads: on a slow link dozens of them starve each other until each one times out.
  export UV_CACHE_DIR="$APP_HOME/.tools/uv-cache" UV_PYTHON_INSTALL_DIR="$APP_HOME/.tools/python" UV_HTTP_TIMEOUT=300 UV_CONCURRENT_DOWNLOADS=2
  local attempt=1
  until .tools/uv venv --quiet --python 3.11 --allow-existing .venv && .tools/uv pip install --python .venv/bin/python --no-deps -r "$LOCK"; do
    [ "$attempt" -ge 10 ] && fail "интернет слишком нестабилен. Запустите команду ещё раз — уже скачанное повторно не загружается."
    attempt=$((attempt + 1)); info "Связь прервалась — продолжаю с места обрыва (попытка $attempt из 10)…"; sleep 5
  done
  .venv/bin/python -c "import fastapi, cv2, $SPEECH" || fail "библиотеки установились с ошибкой."

  say "3/5 · Устанавливаю FFmpeg и Node.js"
  install_tools "$tmp"

  say "4/5 · Создаю ярлык VDS Shorts Factory"
  if [ "$OS" = macos ]; then info "$(.venv/bin/python scripts/build_app.py)"; else .venv/bin/python scripts/linux_app.py install; fi

  say "5/5 · Запускаю"
  .venv/bin/python scripts/launcher.py start ${SHORTS_FACTORY_NO_OPEN:+--no-open}

  say "Готово! VDS Shorts Factory открыт в браузере: http://127.0.0.1:8765"
  if [ "$OS" = macos ]; then
    info "Дальше запускайте его как обычное приложение — из Launchpad или папки «Программы»."
    info "Чтобы закрепить в Dock: откройте приложение, правый клик по иконке в Dock → Параметры → Оставить в Dock."
  else
    info "Дальше запускайте его из меню приложений: «VDS Shorts Factory»."
  fi
  info "Обновить: запустите эту же команду ещё раз. Видео и проекты сохранятся."
}

main "$@"
