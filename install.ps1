# VDS Shorts Factory — установка, обновление и удаление на Windows 10/11 (x64).
#
#   Установить или обновить (PowerShell):
#     irm https://raw.githubusercontent.com/uladzislaududarau/vds-shorts-factory/main/install.ps1 | iex
#   Удалить (видео, проекты и ключи сохраняются):
#     $env:VDS_ACTION='uninstall'; irm https://raw.githubusercontent.com/uladzislaududarau/vds-shorts-factory/main/install.ps1 | iex
#   Удалить полностью, вместе с видео и проектами:  $env:VDS_ACTION='purge'; irm ... | iex
#
# Ставит всё в «%LOCALAPPDATA%\VDS Shorts Factory»: свой Python, библиотеки, FFmpeg и Node.js.
# Права администратора не нужны. Создаёт ярлыки в меню «Пуск» и на рабочем столе.
# Своя папка — $env:VDS_HOME. Установщик ставит только в новую или пустую папку либо обновляет свою установку
# и меняет лишь файлы программы: чужие файлы, в том числе за ссылками и junction, не трогает.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # the progress bar makes Invoke-WebRequest many times slower

function Install-VdsShortsFactory {
  $Repo    = if ($env:VDS_REPO) { $env:VDS_REPO } else { 'uladzislaududarau/vds-shorts-factory' }
  $Branch  = if ($env:VDS_BRANCH) { $env:VDS_BRANCH } else { 'main' }
  $Source  = $env:VDS_SOURCE                                           # локальная папка с кодом (для проверки)
  $AppHome = if ($env:VDS_HOME) { $env:VDS_HOME } else { Join-Path $env:LOCALAPPDATA 'VDS Shorts Factory' }
  $Action  = $env:VDS_ACTION
  $FilesOnly = $env:VDS_FILES_ONLY                                     # проверка установщика: только файлы программы

  # Зафиксированные сборки и их SHA-256 (проверяются после скачивания).
  $FfmpegUrl = @('https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.0.2-essentials_build.zip',
                 'https://github.com/GyanD/codexffmpeg/releases/download/9.0.2/ffmpeg-9.0.2-essentials_build.zip')   # та же сборка на GitHub автора
  $FfmpegSha = '60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba'
  $NodeUrl   = 'https://nodejs.org/dist/v26.13.1/node-v26.13.1-win-x64.zip'
  $NodeSha   = 'e2edda75bfb089654705cf65a13b58933bfd5f57148e8ebda916f58a2474f1f7'
  $UvUrl     = 'https://github.com/astral-sh/uv/releases/download/0.13.8/uv-x86_64-pc-windows-msvc.zip'
  $UvSha     = '529e78a9cec6cd7e3e014f7ecd8bda0c113969d4ed0f2efeedb85c30943325b8'
  $NeedFreeGB = 5

  function Say($text)  { Write-Host ''; Write-Host $text -ForegroundColor White }
  function Info($text) { Write-Host "   $text" }
  function Fail($text) { Write-Host ''; Write-Host "Ошибка: $text" -ForegroundColor Red; throw 'VDS Shorts Factory: установка остановлена' }

  function Download($urls, $target, $sha) {
    $urls = @($urls)                                                   # запасные адреса того же файла — по очереди
    for ($try = 1; $try -le 5; $try++) {
      try { Invoke-WebRequest -Uri $urls[($try - 1) % $urls.Count] -OutFile $target -UseBasicParsing; break }
      catch { if ($try -eq 5) { Fail "не удалось скачать $($urls[0]). Проверьте интернет и запустите команду ещё раз." }; Start-Sleep 3 }
    }
    if ($sha -and (Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash.ToLower() -ne $sha) {
      Remove-Item -LiteralPath $target -Force
      Fail "контрольная сумма $(Split-Path $target -Leaf) не совпала — файл повреждён или подменён. Запустите установку ещё раз."
    }
  }

  # ---- whose folder is it: the installer only ever touches what the studio itself put there
  # Everything the studio has ever shipped at the top of its folder (tests/test_installers.py keeps this in sync).
  $ProgramNames = @('.env.example', '.github', '.gitignore', 'LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md', 'backend',
                    'docs', 'doctor.command', 'frontend', 'install.ps1', 'install.sh', 'pytest.ini', 'scripts',
                    'start.command', 'stop.command', 'tests', 'workers')
  $RuntimeNames = @('.venv', '.tools', '.run')          # Python, FFmpeg, Node.js and logs: the installer rebuilds them
  $DataNames    = @('data', 'database', '.secrets')     # videos, projects and keys
  $NeutralNames = @('desktop.ini', 'Thumbs.db', '.DS_Store')
  $Marker       = '.vds-shorts-factory'                 # written into every folder the installer owns
  $MarkerText   = 'VDS Shorts Factory installation'

  function Get-Entry($path) { Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }
  function Test-Link($item) { [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint) }
  function Test-PlainFile($path) { $i = Get-Entry $path; [bool]($i -and -not $i.PSIsContainer -and -not (Test-Link $i)) }
  function Test-PlainDir($path) { $i = Get-Entry $path; [bool]($i -and $i.PSIsContainer -and -not (Test-Link $i)) }
  function Get-LinkTarget($item) {
    $target = @($item.Target)[0]
    if (-not $target) { return $null }
    if (-not [IO.Path]::IsPathRooted($target)) { $target = Join-Path (Split-Path -Parent $item.FullName) $target }
    [IO.Path]::GetFullPath($target)
  }
  # Deletes a file or a folder. A junction or symbolic link is removed itself and the folder it points to is never
  # entered: Windows PowerShell 5.1's Remove-Item -Recurse would empty that folder.
  function Remove-Entry($path) {
    $item = Get-Entry $path
    if (-not $item) { return }
    if (Test-Link $item) {
      if ($item.PSIsContainer) { [IO.Directory]::Delete($item.FullName, $false) } else { [IO.File]::Delete($item.FullName) }
      return
    }
    if ($item.Attributes -band [IO.FileAttributes]::ReadOnly) {
      $item.Attributes = $item.Attributes -band (-bnot [IO.FileAttributes]::ReadOnly)
    }
    if ($item.PSIsContainer) {
      foreach ($child in @(Get-ChildItem -LiteralPath $item.FullName -Force)) { Remove-Entry $child.FullName }
      [IO.Directory]::Delete($item.FullName, $false)
    } else {
      [IO.File]::Delete($item.FullName)
    }
  }
  function Write-Marker {
    Remove-Entry (Join-Path $AppHome $Marker)
    [IO.File]::WriteAllText((Join-Path $AppHome $Marker), "$MarkerText`n")
  }
  # missing / empty — a new installation; owned — has our marker; legacy — installed before the marker existed;
  # data — only the studio's videos and projects (left by an older uninstall); foreign — anything else.
  function Get-HomeState($dir) {
    $names = @(Get-ChildItem -LiteralPath $dir -Force | ForEach-Object { $_.Name } | Where-Object { $_ -notin $NeutralNames })
    if ($names.Count -eq 0) { return 'empty' }
    $markerFile = Join-Path $dir $Marker
    if ((Test-PlainFile $markerFile) -and ((Get-Content -LiteralPath $markerFile -TotalCount 1) -eq $MarkerText)) { return 'owned' }
    # An installation from before the marker: the program's own files are all there, and it is not a source checkout.
    $config = Join-Path $dir 'backend\config.py'
    if (-not (Get-Entry (Join-Path $dir '.git')) -and (Test-PlainDir (Join-Path $dir 'backend')) -and
        (Test-PlainDir (Join-Path $dir 'frontend')) -and (Test-PlainDir (Join-Path $dir 'scripts')) -and
        (Test-PlainFile (Join-Path $dir 'backend\main.py')) -and (Test-PlainFile (Join-Path $dir 'scripts\launcher.py')) -and
        (Test-PlainFile (Join-Path $dir 'frontend\dist\index.html')) -and (Test-PlainFile $config) -and
        [bool](Select-String -LiteralPath $config -Pattern '^APP_VERSION' -Quiet)) { return 'legacy' }
    $known = $ProgramNames + $RuntimeNames + $DataNames + $Marker
    $foreign = @($names | Where-Object { $_ -notin $known })
    if ($foreign.Count -eq 0 -and (Test-PlainDir (Join-Path $dir 'database')) -and
        (Test-PlainFile (Join-Path $dir 'database\factory.sqlite3'))) { return 'data' }
    return 'foreign'
  }

  # Before anything runs from, stops in, or changes the folder: where does the path really lead, and whose is it?
  $Given = $AppHome
  $Why = 'не пуста, и не похоже, что в ней установлен VDS Shorts Factory'
  $RealHome = [IO.Path]::GetFullPath($AppHome)
  $homeItem = Get-Entry $AppHome
  if (-not $homeItem) { $HomeState = 'missing' }
  elseif (-not $homeItem.PSIsContainer) { $HomeState = 'foreign'; $Why = '— это файл, а не папка' }
  else {
    if (Test-Link $homeItem) { $RealHome = Get-LinkTarget $homeItem }
    if (-not $RealHome -or -not (Test-Path -LiteralPath $RealHome -PathType Container)) {
      $HomeState = 'foreign'; $Why = '— ссылка, которая никуда не ведёт'; if (-not $RealHome) { $RealHome = $Given }
    } else { $HomeState = Get-HomeState $RealHome }
  }
  $profileDir = [IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd('\')
  if ($RealHome.TrimEnd('\') -eq $profileDir -or $RealHome.TrimEnd('\') -eq ([IO.Path]::GetPathRoot($RealHome)).TrimEnd('\')) {
    $HomeState = 'foreign'; $Why = '— это корень диска или домашняя папка'
  }
  function Refuse($what) {   # stops before the first change
    Write-Host ''
    Write-Host "Ошибка: папка «$RealHome» $Why." -ForegroundColor Red
    if ($RealHome -ne [IO.Path]::GetFullPath($Given)) { Info "Путь «$Given» ведёт в эту папку." }
    Info 'Чтобы не задеть чужие файлы, ничего не изменено.'
    if ($what -eq 'install') {
      Info 'Установите программу в новую или пустую папку, например:'
      Info "  `$env:VDS_HOME = `"`$env:USERPROFILE\VDS Shorts Factory`"; irm https://raw.githubusercontent.com/$Repo/main/install.ps1 | iex"
      if (-not $env:VDS_HOME) { Info 'Или переименуйте эту папку и запустите команду ещё раз.' }
    } else {
      Info 'Если программа установлена в другую папку, укажите её в $env:VDS_HOME.'
    }
    throw 'VDS Shorts Factory: ничего не изменено'
  }
  $AppHome = $RealHome

  $Python = Join-Path $AppHome '.venv\Scripts\python.exe'
  function Stop-Server {
    if ((Test-Path -LiteralPath $Python) -and (Test-Path -LiteralPath (Join-Path $AppHome 'scripts\launcher.py'))) {
      & $Python (Join-Path $AppHome 'scripts\launcher.py') stop *> $null
    }
  }

  if ($Action -eq 'uninstall' -or $Action -eq 'purge') {
    Say 'Удаляю VDS Shorts Factory'
    if ($HomeState -in @('missing', 'empty')) { Info 'Папка программы не найдена — удалять нечего.'; return }
    if ($HomeState -eq 'foreign') { Refuse 'uninstall' }
    if (-not $FilesOnly) {
      Stop-Server
      if (Test-Path -LiteralPath $Python) { & $Python (Join-Path $AppHome 'scripts\windows_app.py') remove *> $null }
    }
    foreach ($name in $ProgramNames + $RuntimeNames) { Remove-Entry (Join-Path $AppHome $name) }
    if ($Action -eq 'purge') {
      foreach ($name in $DataNames + $Marker) { Remove-Entry (Join-Path $AppHome $name) }
      $left = @(Get-ChildItem -LiteralPath $AppHome -Force | Where-Object { $_.Name -notin $NeutralNames } | ForEach-Object { $_.Name })
      if ($left.Count -eq 0) {
        foreach ($name in $NeutralNames) { Remove-Entry (Join-Path $AppHome $name) }
        [IO.Directory]::Delete($AppHome, $false)
        # The path was a junction or link to the folder that is now gone: remove the link as well.
        try {
          if ([IO.File]::GetAttributes($Given) -band [IO.FileAttributes]::ReparsePoint) { [IO.Directory]::Delete($Given, $false) }
        } catch { }
      }
      Info 'Удалено полностью, включая видео, проекты и ключи.'
      if ($left.Count -gt 0) { Info "Посторонние файлы не тронуты и остались в папке «$AppHome»:"; Info ($left -join ', ') }
    } else {
      Write-Marker   # a reinstall recognises the folder even when other files lie next to the projects
      Info 'Программа удалена. Видео, проекты и ключи сохранены в:'
      Info $AppHome
      Info 'Повторная установка подхватит их автоматически.'
    }
    return
  }
  if ($HomeState -eq 'foreign') { Refuse 'install' }

  if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { Fail 'нужна 64-битная Windows 10 или 11 на процессоре Intel/AMD. Windows на ARM пока не поддерживается.' }
  $drive = (Split-Path -Qualifier $env:LOCALAPPDATA).TrimEnd(':')
  $freeGB = [math]::Floor((Get-PSDrive $drive).Free / 1GB)
  if ($freeGB -lt $NeedFreeGB) { Fail "мало места на диске ${drive}: свободно $freeGB ГБ, нужно хотя бы $NeedFreeGB ГБ." }

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('vds-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    Say '1/5 · Загружаю VDS Shorts Factory'
    $code = Join-Path $tmp 'code'
    if ($Source) {
      $code = $Source
    } else {
      if (-not $Repo) { Fail 'в установщике не указан репозиторий GitHub (VDS_REPO).' }
      Download "https://codeload.github.com/$Repo/zip/refs/heads/$Branch" (Join-Path $tmp 'code.zip') $null
      Expand-Archive -LiteralPath (Join-Path $tmp 'code.zip') -DestinationPath $code
      $code = (Get-ChildItem -LiteralPath $code -Directory | Select-Object -First 1).FullName
    }
    if (-not ((Test-Path (Join-Path $code 'backend\main.py')) -and (Test-Path (Join-Path $code 'frontend\dist\index.html')))) {
      Fail 'скачанный код неполный.'
    }
    if ($HomeState -in @('owned', 'legacy')) {
      Info 'Найдена установленная версия — обновляю. Видео и проекты сохранятся.'
      if (-not $FilesOnly) { Stop-Server }
    } elseif ($HomeState -eq 'data') { Info 'Найдены видео и проекты VDS Shorts Factory — программа подключит их.' }
    # Only the program's own files are replaced: videos, projects, keys, installed tools and other files stay as they are.
    New-Item -ItemType Directory -Force -Path $AppHome | Out-Null
    Write-Marker   # first, so that an interrupted installation is still recognised as ours
    foreach ($name in $ProgramNames) {
      $to = Join-Path $AppHome $name
      Remove-Entry $to
      $from = Join-Path $code $name
      if (Test-PlainDir $from) {
        # /XJ: junctions in the source are not followed.
        robocopy $from $to /E /XJ /NFL /NDL /NJH /NJS /NP /XD node_modules __pycache__ .pytest_cache | Out-Null
        if ($LASTEXITCODE -ge 8) { Fail "не удалось скопировать файлы программы (robocopy $LASTEXITCODE)." }
        $global:LASTEXITCODE = 0   # robocopy reports copied files as 1–7
      } elseif (Test-PlainFile $from) { Copy-Item -LiteralPath $from -Destination $to -Force }
    }
    if ($FilesOnly) { Info "Файлы программы на месте: $AppHome"; return }   # installer tests

    Say '2/5 · Устанавливаю FFmpeg, Node.js и Python'
    $tools = Join-Path $AppHome '.tools'
    $bin = Join-Path $tools 'bin'
    New-Item -ItemType Directory -Force -Path $bin | Out-Null
    if ((Test-Path (Join-Path $bin 'ffmpeg.exe')) -and (Test-Path (Join-Path $bin 'ffprobe.exe'))) { Info 'FFmpeg уже установлен.' }
    else {
      Info 'Скачиваю FFmpeg 9.0.2 (~115 МБ)…'
      Download $FfmpegUrl (Join-Path $tmp 'ffmpeg.zip') $FfmpegSha
      Expand-Archive -LiteralPath (Join-Path $tmp 'ffmpeg.zip') -DestinationPath (Join-Path $tmp 'ffmpeg')
      Get-ChildItem -Path (Join-Path $tmp 'ffmpeg') -Recurse -Include ffmpeg.exe, ffprobe.exe | Copy-Item -Destination $bin -Force
    }
    if (Test-Path (Join-Path $bin 'node.exe')) { Info 'Node.js уже установлен.' }
    else {
      Info 'Скачиваю Node.js v26.13.1 (~35 МБ) — нужен для загрузки видео с YouTube…'
      Download $NodeUrl (Join-Path $tmp 'node.zip') $NodeSha
      Expand-Archive -LiteralPath (Join-Path $tmp 'node.zip') -DestinationPath (Join-Path $tmp 'node')
      Get-ChildItem -Path (Join-Path $tmp 'node') -Recurse -Filter node.exe | Select-Object -First 1 | Copy-Item -Destination $bin -Force
    }
    $uv = Join-Path $tools 'uv.exe'
    if (-not (Test-Path $uv)) {
      Info 'Скачиваю установщик Python (uv)…'
      Download $UvUrl (Join-Path $tmp 'uv.zip') $UvSha
      Expand-Archive -LiteralPath (Join-Path $tmp 'uv.zip') -DestinationPath (Join-Path $tmp 'uv')
      Get-ChildItem -Path (Join-Path $tmp 'uv') -Recurse -Filter uv.exe | Select-Object -First 1 | Copy-Item -Destination $tools -Force
    }
    & (Join-Path $bin 'ffmpeg.exe') -version *> $null
    if ($LASTEXITCODE -ne 0) { Fail 'FFmpeg не запускается. Возможно, его заблокировал антивирус.' }

    Say '3/5 · Устанавливаю библиотеки (первый раз — несколько минут)'
    $env:UV_CACHE_DIR = Join-Path $tools 'uv-cache'
    $env:UV_PYTHON_INSTALL_DIR = Join-Path $tools 'python'
    $env:UV_HTTP_TIMEOUT = '300'
    $env:UV_CONCURRENT_DOWNLOADS = '2'   # on a slow link many parallel downloads starve each other into timeouts
    Push-Location $AppHome
    try {
      for ($attempt = 1; ; $attempt++) {
        & $uv venv --quiet --python 3.11 --allow-existing .venv
        if ($LASTEXITCODE -eq 0) { & $uv pip install --python .venv\Scripts\python.exe --no-deps -r backend\requirements-portable.lock }
        if ($LASTEXITCODE -eq 0) { break }
        if ($attempt -ge 10) { Fail 'интернет слишком нестабилен. Запустите команду ещё раз — уже скачанное повторно не загружается.' }
        Info "Связь прервалась — продолжаю с места обрыва (попытка $($attempt + 1) из 10)…"
        Start-Sleep -Seconds 5
      }
      & $Python -c 'import fastapi, faster_whisper, cv2'
      if ($LASTEXITCODE -ne 0) { Fail 'библиотеки установились с ошибкой.' }

      Say '4/5 · Создаю ярлыки VDS Shorts Factory'
      & $Python scripts\windows_app.py install
      if ($LASTEXITCODE -ne 0) { Fail 'не удалось создать ярлыки.' }

      Say '5/5 · Запускаю'
      if ($env:VDS_NO_OPEN) { & $Python scripts\launcher.py start --no-open } else { & $Python scripts\launcher.py start }
      if ($LASTEXITCODE -ne 0) { Fail "сервер не запустился. Журнал: $AppHome\.run\server.log" }
    } finally { Pop-Location }

    Say 'Готово! VDS Shorts Factory открыт в браузере: http://127.0.0.1:8765'
    Info 'Дальше запускайте его ярлыком на рабочем столе или из меню «Пуск».'
    Info 'Обновить: выполните эту же команду ещё раз. Видео и проекты сохранятся.'
  } finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

Install-VdsShortsFactory
