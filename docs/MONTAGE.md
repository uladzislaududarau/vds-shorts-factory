# Montage: combine multiple videos

Added November 21, 2026. Open Montage in the sidebar. Media processing runs locally.

## Workflow

1. Choose Montage → New montage.
2. **Clips.** Add MP4/MOV/MKV/WebM from your computer or choose from Library. A **source fragment** uses clean source video without burned-in captions; you can extend its boundaries beyond the detected moment and reuse the existing transcript. A **ready MP4** keeps its existing crop, audio and captions; additional captions default to off. Click a clip to edit. Trim using sliders, precise seconds or start/end-at-current-frame buttons. Set volume from 0–200% or mute. Reorder with arrows or drag on the bottom timeline.
3. **Audio.** Generate ElevenLabs AI music for the entire montage, or add your own MP3/WAV/M4A/AAC/OGG/FLAC. Music genres include children/cartoon, action, epic, cheerful, calm lo-fi, thriller, romance, sports, hip-hop, inspiring, comedy, horror and custom description. Genre and tempo (automatic/slow/medium/fast) are dropdowns; optionally add wishes, consent to credit use and Generate music. Duration equals the sum of trimmed clips. The result starts at zero, covers the timeline at 35% volume and fades out. New variants replace the current track; previous ones remain available to audition and restore. Extending the edit afterward shows a warning. Uploaded audio starts at the playhead and supports timeline start, duration, source offset, volume and fades. Normalize loudness targets −14 LUFS.
   **AI voiceover.** Below the music, pick a voice saved in Settings → Voice, paste up to 5000 characters and choose Voice the text. The full MP3 goes onto the timeline, even if you add the video later. Use the voiceover player to hear the entire take. A new take replaces the previous voiceover at the same position. Music and uploaded audio duck to 35% during the voiceover. Use «Lower music under the voice» to control ducking.

   **Audio timeline.** Drag the middle of an audio block to move it along the timeline or across lanes. Pull either edge to trim or restore part of the source. You can also use the track's time fields, or focus its body or an edge and use the arrow keys.

   **Voice tuning.** The voiceover panel picks the ElevenLabs model (Eleven v4, Eleven v3, Multilingual v2 and Flash v2.5 are always listed, plus the account's other text-to-speech models from `GET /api/montage/voice-models`; the Settings model is the fallback) and has «Voice settings»: speed 0.7–1.2, stability, similarity, style exaggeration and speaker boost. They are sent as `voice_settings` for that request only; untouched sliders keep the voice's own settings from the ElevenLabs account. The values are remembered in the browser (`factory-voice-tuning`). With Eleven v3 or newer, the «Delivery» buttons insert tags such as `[excited]` or `[whispers]` at the cursor; older models are steered by punctuation. Tags and SSML breaks are removed from caption words, and the character timestamps still match. «New take» sends `fresh: true`, so the same text and settings produce a new take instead of the cached MP3.

   **Local VoxCPM2.** In **Audio → Voiceover → Voiceover provider**, select **VoxCPM2 (local)**. The choice is remembered in the browser (`factory-voice-provider`). The engine card shows what is needed next. On first use, **Install VoxCPM2** queues a `voxcpm_install` job, which also appears in Queue. The job downloads Python 3.12 and the pinned, hash-checked libraries (`workers/voxcpm/requirements.lock`, about 0.6 GB on disk) into `data/voxcpm/venv`. It then downloads the 2.3 GB model weights (`mlx-community/VoxCPM2-4bit` at a fixed revision, size and SHA-256 checked) into `data/voxcpm/model`. After **Pause**, **Resume installation** continues the download where it stopped. After a failure, **Retry installation** does the same. You can record a sample and prepare the text while the job runs.

   After installation, Factory starts the engine on demand and shows each step on the card: starting the engine, loading the model into memory, ready. After 20 minutes without voiceover, the engine exits to free memory and starts again with the next request. It also exits with Factory. If it stops with an error, **Start again** restarts it. The engine log is `data/voxcpm/service.log`. Pick a saved voice, or choose **New sample…** and record or upload 3–30 seconds of speech. A new sample needs the box «This is my voice, or I have its owner's consent» before it can be used or saved. Enter up to 1,000 characters and generate. An unsaved sample stays in memory in the open editor and is sent only to the local engine. The generated take is stored in the montage media library. A new take keeps the voice track's start, lane, and volume. VoxCPM2 returns no word times. For captions, select **AI voiceover** as the subtitle source and use **Recognize speech**: Whisper transcribes the take on this computer.

   The local engine requires an Apple Silicon Mac with macOS 14 or later. On other systems, the card explains this and ElevenLabs remains available. The engine runs in its own environment (uv-managed CPython, separate from the app runtime). It listens on a Unix socket in a temporary folder only your user can open (`GOLOS_SOCKET`), so no other program can stand in for it. The browser only talks to Factory: `GET /api/montage/voice/voxcpm/status`, `POST /api/montage/voice/voxcpm/install`, `POST /api/montage/voice/voxcpm/start`, and `POST /api/montage/projects/{id}/voice/voxcpm` with multipart `text` and a PCM WAV `reference`. Factory proxies the request to the engine.

   A Golos Studio from the standalone package that you run yourself on `127.0.0.1:8787` (`GOLOS_PORT` changes the port) is used only after you connect it. While VoxCPM2 is not installed, the engine card finds it and offers **Connect** (`POST /api/montage/voice/voxcpm/studio`). Factory remembers which program it is: your user, its command line and working folder, read with `lsof`. Before every request it checks that the same program still listens on the port. Until you connect it, and whenever the check fails, Factory only reads its status and sends it no sample or text. If the studio moves to another folder, connect it again.

   **My voices.** Up to 20 named VoxCPM2 voices, one speaker each. Save a sample under **Save to My voices** in the editor, or manage the list in **Settings → Voice → VoxCPM2 · on this Mac**: listen, rename, delete, add a new one. Samples are WAV files in `data/voices` (outside `data/voxcpm`, so reinstalling the engine keeps them); the list is the `voxcpm_voices` table with the consent time. The editor remembers the last chosen voice (`vds-voxcpm-voice`) and lists the most recently used first. Takes made with a saved voice are labelled `VoxCPM2 · <name>`; deleting the voice keeps them. Endpoints: `GET|POST /api/montage/voice/voxcpm/voices`, `PATCH|DELETE /api/montage/voice/voxcpm/voices/{id}`, `GET …/{id}/file`; `POST /api/montage/projects/{id}/voice/voxcpm` takes `voice_id` or `reference`.

   **Takes.** Every ElevenLabs and VoxCPM2 voiceover of a montage is listed under **Takes**, newest first: play, rename, download (named after the take), put back on the timeline, or remove from the list. Putting a take back replaces the current voice track and keeps its start, lane and volume; an ElevenLabs take brings back its word timings. Removing a take only hides it: the file stays in the montage library. Voices that were on the timeline before this list existed appear in it automatically. The list is the `voice_takes` table (`GET /api/montage/projects/{id}/voice/takes`, `GET|PATCH|DELETE …/takes/{take}`), and deleting the montage clears it.

   **Caption text editor.** In Subtitles, words are edited as phrases, exactly as they appear on screen (same words-per-screen, pause and sentence rules as the player). Each row shows the phrase start as `m:ss.d` on the montage timeline; a click jumps the player there, and the playing phrase is highlighted. Enter or leaving the field saves the change, and Esc cancels it. With the same number of words every timestamp is kept; otherwise the phrase's time span is shared out by word length.

   **Motion 3D captions.** In Subtitles → «Motion 3D», choose a style and adjust Size and Vertical offset. Size scales the text and Vertical offset moves it up or down from the chosen position. Both settings apply to the preview and exported MP4. See [MOTION_3D.md](MOTION_3D.md).
4. **Captions.** Five templates: bold accent, word box, one word, minimal and neon. Configure text/accent colors, size, position, outline, words per screen and uppercase. Template previews use the output renderer. Recognize speech runs local Whisper using Settings → AI. Correct each clip's words afterward.
5. **Format.** The row above the preview holds four dropdowns, like the speed control below it. Choose vertical 9:16 at 1080×1920, horizontal Full HD at 1920×1080, square 1:1 at 1080×1080, or LinkedIn 4:5 at 1080×1350. Fit mismatched clips using blur, crop-to-fill or letterboxing. Choose 30/60 FPS and one of three quality levels. Changes show in the preview at once.
6. Create video queues a render. When ready, watch/download MP4 or reveal it in the file manager. SRT is saved alongside it.

Projects save automatically. The editor player is a fast approximate browser preview; only the finished MP4 is the exact result.

## Initial limits

- Up to 40 clips, 30 audio tracks and ten minutes of output.
- Direct cuts only; no transitions, video effects or keyframes.
- Captions do not cross cuts. Words truncated by a clip boundary are omitted.
- Transcription uses the selected model. Tiny is faster but less accurate; review before publishing.
- Confirm usage rights when uploading. Responsibility for source material and music remains with the user.

## Implementation

`backend/montage.py` defines `MontagePlan`, FFprobe-validated imports, SHA-256 deduplication, transcription, FFmpeg graphs and `/api/montage/*`. `backend/montage_captions.py` implements Pillow caption templates, frames and previews, with system-font fallback including Cyrillic.

Queue kinds `montage` and `montage_words` share FFmpeg/Whisper semaphores with the studio. Tables are `montage_projects` and `montage_media`. Media, word cache and previews live in `data/montage/`; output is `data/renders/montage-*.mp4`.

Each input is trimmed with `-ss/-t`, converted to target dimensions/FPS and padded/trimmed to a frame boundary using `tpad` + `trim` to avoid audio drift at cuts. Tracks use `adelay` + `amix`, then `loudnorm`. QC shares Clip Studio's full decode, geometry, duration, FPS, audio alignment and metadata checks.

## Verification

`tests/test_montage.py` exercises actual MP4 output in all four formats, trimming, muted clips, overlaid MP3, caption-box pixels, validation, library fragments with transcripts, template previews and queued-job reporting.

`scripts/qa_montage.mjs` exercises a running browser/server: upload, trim, playback, music, actual Russian transcription, render and 1440/768/390 layouts. Local reports are `docs/montage-browser-qa.json` and `docs/browser-qa/montage/`.

## AI music internals

`POST /api/montage/projects/{id}/music` accepts genre, tempo, wishes and required consent. Before queuing it checks the ElevenLabs key and Eleven Music limits, including queued generations.

The `montage_music` job uses Generate Reel's `compose_music` in `backend/audio_replacement.py`: `music_usage` accounting, no automatic paid retries and preservation of a paid result when paused. It uses the configured model (`music_v2_5`), `force_instrumental` and montage duration.

Each deliberate generation creates a new variant. Retrying the same job after failure/pause reuses its paid file. The result enters the plan as `kind: "music"`. Revision checking returns 409 if the music job changed the plan during editing; the editor merges the AI track with user edits and saves again. Automated tests supply a mocked ElevenLabs response containing an actual MP3 of the required duration and make no paid calls.

`POST /api/montage/projects/{id}/voice` takes `text`, `voice_id`, `voice_name` and required consent, calls the shared cached TTS (`voice_preview` with a 5000-character limit) synchronously and returns the registered media; the editor adds the track itself. Ducking is `voice_spans` + `duck_expression` in `backend/montage.py` (`plan.duck`, default on).
