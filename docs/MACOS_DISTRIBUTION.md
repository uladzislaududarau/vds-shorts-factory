# macOS application and DMG

## Status

A standalone Apple Silicon build uses a native AppKit/WKWebView window and bundles Python 3.11, dependencies, FFmpeg, FFprobe and Node.js. It does not bundle Electron/Chromium. Whisper models download on first use.

Local builds passed native-window, MLX Metal, Numba JIT, file import, clip creation, queued render, MP4/ZIP download and signature-integrity checks. The initial build used ad-hoc signing. A later Developer ID preview also passed with library validation enabled. Local testing does not replace testing on a clean Mac, and these previews are not approved public releases.

For local evaluation, Homebrew tools and their dynamic dependencies are copied and rewritten to use bundle-relative paths. End users do not need Homebrew. The builder refuses to notarize this local-tools variant. Distribution candidates use source-built FFmpeg/FFprobe and source-built LGPL FFmpeg libraries for OpenCV, with pinned source archives, hashes, license texts and rebuild instructions included in the bundle. Node.js is downloaded from its pinned official archive and verified by SHA-256. The builder refuses notarization without the source-accompanied media tools.

## Build for local evaluation

```sh
npm --prefix frontend run build
.venv/bin/python scripts/macos/build.py --local-tools /opt/homebrew/bin
```

Outputs are outside the repository in `~/Desktop/VDS Shorts Factory Builds/`. DMG contains the app and an Applications shortcut. A `local-test` suffix means it must not be presented as a verified public release. To install, drag the app into Applications; opening the DMG alone does not install it.

The builder checks Python dependency versions against `backend/requirements-runtime.lock`. It signs individual native files before the outer bundle. Developer ID builds enable Hardened Runtime and retain library validation. Python/Node receive JIT entitlements for Numba/LLVM and V8. Ad-hoc builds additionally disable library validation because they have no Team ID; this exception does not apply to Developer ID.

Current MLX native libraries require macOS 26.2. The distribution minimum is calculated from every bundled native component. Homebrew local builds are for the build machine only: some dylibs declare newer deployment targets despite working locally. Compatibility with other macOS versions and Intel is not established. `Resources/BUILD.json` records the build contents.

## Data and processes

Code/UI remain in `.app/Contents/Resources/app`. Videos, SQLite, keys, models and logs live in `~/Library/Application Support/VDS Shorts Factory/`, shared with the existing installation. `SHORTS_HOME` overrides the data directory and `SHORTS_PORT` the port. Source installations without these variables retain their existing behavior.

The server listens only on 127.0.0.1. Before importing the backend or opening SQLite it locks the profile and binds its port. If another installation occupies 8765, the app reports a conflict without stopping it. Finish active work and stop the old installation before switching. Closing the window keeps the server running; Quit shuts it down while preserving projects. View → Start Local Server restarts after a stop through the UI.

## Checks

```sh
SHORTS_HOME=/tmp/vds-desktop-tests .venv/bin/python -m pytest \
  tests/test_system.py tests/test_desktop.py tests/test_portable.py tests/test_publishing.py -q

.venv/bin/python scripts/macos/check.py \
  "$HOME/Desktop/VDS Shorts Factory Builds/VDS Shorts Factory-local-test.app" \
  --report-dir "$HOME/Desktop/VDS Shorts Factory Builds/qa-final"
```

`check.py` uses a separate profile and free port. It checks a real WKWebView, captures the UI, runs bundled MLX/Numba and processes a generated video through the API. Captions are disabled for its sine-wave fixture. This does not verify actual model download/transcription, YouTube downloading or paid integrations.

## Remaining public-release steps

1. A Developer ID Application certificate and matching private key were installed on November 24, 2026. CSR matching and Apple-timestamped signing passed. On another build machine, install a Developer ID Application certificate with its private key and check `security find-identity -v -p codesigning`. Apple Development is unsuitable for this distribution path.
2. Notary authentication was configured and verified on November 24, 2026, using local Keychain profile `vds-shorts-factory`. Configure credentials separately on other machines. Never commit passwords, API keys or private keys, or send them in chat.
3. Build the media tools with `scripts/macos/build_media_tools.py`, the pinned `media-sources.json` lock and its source archives. Pass the resulting directory through `--media-tools`; do not use `--local-tools` for distribution. The source archives, rebuild script, configurations and licenses are included in the app.
4. Build with `--identity 'Developer ID Application: …' --notary-profile PROFILE`. On Accepted, the builder staples tickets, validates stapler/Gatekeeper and creates a SHA-256 file. Do not publish an unaccepted candidate.
5. Test the exact final DMG on a clean Mac without Python/Homebrew: import, Whisper model, render, WebKit file handling, external OAuth and relaunch after copying into Applications.
6. Upload the checked DMG and checksum to GitHub Releases in the public application repository and update the separate website's buttons. A later R2 mirror can use the custom domain. Do not host release binaries in the website's private repository.

The Developer ID preview is in the local `Developer ID Preview` folder. An intermediate preview upload was cancelled to avoid two large transfers over the slow connection; its submission is not evidence of notarization.

A background task builds the source-accompanied final candidate, runs runtime/render checks, signs with Developer ID and submits it for notarization. Live status is `~/Desktop/VDS Shorts Factory Builds/Release 1.0.1.noindex/status.json`; the log is `build.log` alongside it. After Accepted it staples tickets and checks Gatekeeper. The task never publishes to GitHub or the website. It uses ULMO/LZMA compression, freezes source in `source-snapshot` and records hashes in `source-manifest.json`. A temporary `caffeinate -i` assertion prevents idle sleep while the task runs and ends with it. Public publication has not been performed.

Apple references: [Developer ID](https://developer.apple.com/developer-id/) and [notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow).

## Startup screen and development copies

The native window shows the original green brand mark centered on a flat dark background while the local server and React interface load. A soft opacity pulse respects macOS Reduce Motion. The overlay disappears after the first populated React frame. `check.py` verifies the logo, centering, animation setting and dismissal through native smoke checks.

Temporary build directories use a `.noindex` suffix to reduce accidental indexing of development copies. Keep one installed application in `/Applications`; unregister obsolete test copies rather than resetting the entire Launch Services database. Opening a DMG is not installation. Current notarization candidates frozen before a startup-screen update must be rebuilt and notarized again before public release.

## Source-accompanied media build

```sh
.venv/bin/python scripts/macos/build_media_tools.py \
  --source-lock scripts/macos/media-sources.json \
  --archives /path/to/downloaded-source-archives \
  --work /tmp/vds-media-build \
  --output /path/to/media-tools

.venv/bin/python scripts/macos/background_candidate.py \
  --identity "Developer ID Application: YOUR NAME (TEAMID)" \
  --notary-profile YOUR_KEYCHAIN_PROFILE \
  --media-tools /path/to/media-tools
```

The work path must not contain spaces. The media build produces separate GPL FFmpeg/x264 command-line tools and LGPL FFmpeg shared libraries for OpenCV. The application builder follows native dependencies and removes unused OpenCV wheel libraries, copies additional VMAF/MLX Whisper notices and indexes Python package licenses. View → Third-party Licenses opens these notices and media sources. Users can rebuild or replace the LGPL libraries; modifying signed contents requires signing the modified bundle again (ad-hoc signing is sufficient for local evaluation).

Before notarization, authored fixtures verify visible captions in four formats, montage captions/music and audio replacement against the actual bundled backend, Python and tools. These are local synthetic-media tests, not verification of paid APIs or downloaded Whisper models. The driver then mounts the accepted final DMG read-only and repeats isolated startup/runtime/render checks. Its status explicitly records that a separate physical clean Mac has not been tested.
