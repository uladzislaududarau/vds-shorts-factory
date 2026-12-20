# VDS Shorts Factory: technical documentation

See [README](../README.md) for installation.

The local studio supports macOS, Windows and Linux. Its stack includes React, TypeScript, Vite, Tailwind, a Radix-based button, FastAPI, SQLite, MLX Whisper, OpenCV, PySceneDetect and FFmpeg. The server listens at **http://127.0.0.1:8765**.

## Developer setup

From the project directory, use `./start.command`, `./stop.command` and `./doctor.command`. On macOS the server runs through launchd, independently of Terminal. `./scripts/setup.command` creates a Python 3.11 development environment with uv, installs `backend/requirements-runtime.lock` and builds the UI. It requires Node.js 22.12+ and FFmpeg/FFprobe on PATH. `.venv/bin/python scripts/build_app.py` creates a launcher application for this checkout.

Production UI files in `frontend/dist` are committed so users do not need to build the UI. After editing `frontend/src`, run `npm --prefix frontend run build` before committing. Dependency sets are `backend/requirements-runtime.lock` for Apple Silicon, `backend/requirements-macos-intel.lock` for Intel Mac, and `backend/requirements-portable.lock` for Windows/Linux. Each lockfile header documents regeneration. GitHub Actions runs unit tests and fresh-install checks on all three operating systems through `.github/workflows/tests.yml`.

The marketing website is maintained in a separate private repository. It must not be added to this application repository.

## Local API protection

The server listens on 127.0.0.1 only. It rejects other `Host` headers and cross-site `Origin`s, and it requires `X-Factory-Client: local` for requests that change state.

**Session.** Every `/api` request also needs the studio's session (`backend/session.py`). Only the studio's own interface and tools get it, so another program on the computer, another user's account or a web page gets 401. The interface is opened through a one-time link, `/api/session/start?ticket=…`, signed with the studio's key. Opening that link sets an HttpOnly, SameSite=Strict cookie for `/api` only (pages, scripts and fonts never carry it). It stays valid for 30 days and renews itself while in use.
- **Mac app.** It makes a new key on every launch and passes it to its server (`VDS_SESSION_KEY`). Before it loads or reloads the page, it asks the server on its port to sign a random nonce (`/api/session/proof`). Without a valid proof it loads no page, and it allows the microphone and the native voice preview only while the proof holds. While it does not hold, for example after the server stopped, the open page cannot send requests to the port. When another program already uses port 8765, the app starts its server on the next free port (up to 8784), so both keep working; only connecting a new YouTube channel needs 8765.
- **Browser installations.** Windows, Linux and source installations keep the key in `.secrets/session.key`, readable only by your user. `scripts/launcher.py` opens the browser through the link, and `launcher.py url --origin http://localhost:5173` prints a link for the Vite development server.
- **Scripts.** The studio's own scripts send `backend.session.headers()`.
- **Without a session.** `/api/health`, the session handshake and Google's return after YouTube sign-in (checked by its one-time `state` instead) answer without the session.

**Request bodies.** Bodies are limited while they arrive (`backend/limits.py`). A body over its route's limit is refused by its `Content-Length` before anything is read, and reading stops as soon as the stream passes the limit. Video and audio uploads must state their size. They first reserve twice that size on the disks, for Starlette's temporary copy and the studio's own copy, on top of the minimum free space and other uploads in progress.

**Installers.** The installers write a `.vds-shorts-factory` marker into the folder they own. They install only into a new or empty folder, update a marked installation or one made before the marker (recognised by the program's own files, never a source checkout), and adopt a folder that holds only the studio's projects. Any other folder is left unchanged with an explanation. Update and uninstall touch only the program's own top-level names. `--purge` / `purge` also removes the studio's data. Other files stay in every mode, and links and junctions are removed themselves, never followed. `tests/test_installers.py` runs these scenarios in temporary folders: bash on macOS and Linux, Windows PowerShell 5.1 and PowerShell 7 on Windows.

**Known limitations.**
- **Separate Golos Studio.** Golos Studio shares no key with the studio, so a connected Golos Studio is recognised by its owner, command line and working folder, checked again before every request. A program of the same user started with the same command from the same folder, or one that replaced Golos Studio's files, would pass. Factory's own VoxCPM2 engine has no such gap: it listens on a private socket.
- **Browser cookie.** The browser sends the session cookie with `/api` requests to whatever answers on 127.0.0.1, because cookies are not separated by port: another local web server opened in the same browser, or a program that takes the studio's port while the studio is stopped and its tab is still open. Such a program could use the cookie for up to 30 days. To end every browser session, stop the studio, delete `.secrets/session.key` and start it again. The Mac app is not affected: the key changes on every launch, its window opens no other local port, and its page cannot reach the port while the server is stopped.

## Main workflow

For YouTube, use Add video → YouTube → Sign in to YouTube, finish sign-in in the dedicated Chrome profile, then connect. Paste a URL, confirm rights and choose Download and analyze. Download and downstream analysis use the persistent queue. See [YouTube](YOUTUBE.md).

1. Import MP4/MOV/MKV/WebM files, multiple files or a folder; state usage rights.
2. Configure duration, language, profile and threshold. Local Whisper and heuristic ranking work without an API key.
3. Review a candidate in its source context and open Clip Studio.
4. Set segments, format, crop, captions and audio, then Generate Reel.
5. Wait for QC and watch the **ready MP4**. Download MP4/ASS/SRT; batch ZIP supports optional CSV/JSON reports.

Whisper weights download from Hugging Face to `data/models/` on first analysis. Afterward that model can process locally without network access. Local mode does not send source material to the cloud. Allow a 512 MB reserve plus space for the source, WAV and expected output; dependencies and weights require additional space.

## Cloud integrations

Gemini: save the key, test the connection, choose an account-accessible model and enable cloud processing. Each analysis requires separate consent to submit transcripts/previews. The key is stored in `.secrets/gemini.key` with file mode `0600` and directory mode `0700`, excluded from Git and never returned to the UI. This is local file storage, not macOS Keychain, and does not prevent local administrator access.

OpenAI supports transcript analysis and selected-frame review. ElevenLabs supplies voice samples and the separate script/voice pilot, plus music/voice replacement in Generate Reel. See [AI connections](AI_CONNECTIONS.md) and [audio replacement](AUDIO_REPLACEMENT.md).

An active USD budget requires user-supplied pricing. Unknown prices block new requests. Token estimates do not replace provider billing; request-count limits are separate. Test connection checks authorization/model access, rather than actual multimodal generation.

## Batch library

Select clips → Generate Reel → unified settings → Create and download ZIP. Audio replacement can generate independent AI music or revoice recognized words without writing a new script. Collection and deletion actions preserve source videos. Downloads sanitize user metadata; ZIP contains MP4 only by default. See [library/export behavior](EXPORT_AND_LIBRARY.md).

## Storage

| Data | Path |
|---|---|
| Originals | `data/sources/` |
| Word timestamps | `data/transcripts/` and SQLite |
| AI cache | `data/ai-cache/` |
| Editing plans and scenes | `data/projects/` |
| Checked MP4 / ASS / SRT | `data/renders/` |
| ZIP exports | `data/exports/` |
| Database and queue | `database/factory.sqlite3` |
| Server log | `.run/server.log` |

Do not move `.venv` separately: its Python links depend on the installation path. Recreate the environment after moving. For backup, stop the server and copy `data/` and `database/`; protect secrets separately.

## Practical limits

- Local ranking uses phrases, pauses, speech density and language features, rather than LLM-level meaning. Its Visual Interest score is zero and confidence is low. Gemini uses overlapping text windows followed by actual audio/video previews; OpenAI reviews transcript text and selected images.
- Smart Crop tracks the largest visible face with a Haar detector and smooths motion. It does not identify the active speaker or important objects, and cannot guarantee all faces remain visible. Review the finished file and choose the appropriate no-face fallback.
- Editing supports precise trims, segments, long-pause shortening, loudness normalization and denoising. Cuts are direct; there is no general automatic creative direction or complex transition system.
- Word-level captions can be burned in through Pillow RGBA and FFmpeg overlay without libass. MP4/ASS support highlights and a short pop-scale. Clip-specific text correction and SRT/ASS export are available. The editor preview is approximate.
- QC fully decodes files and checks duration, dimensions, FPS, audio and timing alignment. It does not certify meaning, transcript accuracy, face framing or subjective quality.
- The persistent queue limits Whisper/AI/FFmpeg concurrency. Pause/Cancel stops owned subprocesses; Resume reruns unfinished stages while preserving completed caches. Crashes requeue Running jobs; normal shutdown pauses them.
- yt-dlp supports public videos or an explicitly connected session. Authentication does not bypass DRM or account restrictions. Gemini URL analysis alone does not produce a local file or word timestamps.
- YouTube publishing uses a separate OAuth channel connection, OpenAI text, resumable upload and an hourly schedule. A local LLM adapter and the complete author-commentary workflow remain unimplemented.

## Verification

```sh
.venv/bin/python -m pytest
npm --prefix frontend run build
.venv/bin/python scripts/e2e_local.py
.venv/bin/python scripts/e2e_batch.py
```

The E2E scripts require a running server and create explicitly authored test material with synthetic macOS speech. They exercise real local transcription, analysis, rendering and export. These are test fixtures, not user videos. Reports such as `docs/e2e-result.json` are generated locally and may not be committed.

Further reading: [architecture](ARCHITECTURE.md), [providers](AI_PROVIDERS.md), [user guide](USER_GUIDE.md), [troubleshooting](TROUBLESHOOTING.md), and [YouTube publishing](YOUTUBE_PUBLISHING.md).

## News from the author

`GET /api/news` downloads `announcements.json` from the `news` branch of the public repository (`backend/news.py`,
`FACTORY_NEWS_URL` overrides) at most once every 9 minutes; open pages ask every 10. The request carries no user or
project data. Entries are validated by `backend/news_format.py`: plain text only, https links to an allow-list of
sites, at most 20 entries and 64 KB. Every news is listed in the bell in the top bar; one with `style: popup` also opens as a window until it is closed. Read news are remembered in the `news_seen` table and stay in the list; the check is turned off in
Settings → About.

Publishing: `python3 scripts/news.py add --title "…" --text "…" [--title-en … --text-en …] [--popup] [--link URL]`,
then `list` / `remove ID`. It asks before sending and uses the GitHub CLI. Only version 2.0.6 and newer shows news.
There are no accounts or statistics: news go to everyone (optionally narrowed by platform or version), and nobody
can see who received them.

## Local acceptance and YouTube import (2.0.7)

The session-protected GET /api/legal returns the revision and the first local acceptance time (Unix seconds, null until accepted). Only an explicit POST with the current revision and boolean accepted=true starts the workspace and queue. Health, session bootstrap and service controls remain available. Other protected calls return 428 until acceptance. Do not auto-accept on a real profile.

All 12 languages in `frontend/src/legal/` are bundled offline. The language selector loads the current dictionary and legal texts together. Change the revision together in `backend/main.py` and `frontend/src/components/legal.tsx` when renewed acceptance is needed. Routine app upgrades preserve the record in SQLite. An isolated SHORTS_HOME is suitable for fresh-install testing.

Both YouTube import routes require boolean `rights_confirmed: true` for the submitted URL and a non-empty rights basis. Old queued jobs keep their original payloads. Local file import is unchanged.
