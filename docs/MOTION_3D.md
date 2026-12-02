# Motion 3D — Cinematic Motion Captions

Montage → **3 · Субтитры** → **Motion 3D**. Animated 3D captions built from the montage's own words: the clips' speech (Whisper) or the ElevenLabs voiceover, with the existing phrase editor. Everything runs on this computer; no API or paid service is involved.

## Styles

| Style | What it does | Sound |
|---|---|---|
| **Smart Cinematic** | A calm caption line ("rail": Rise by default, Cascade after a pause, Marker for fast speech, Focus Pull for slow speech) plus rare big accents chosen by meaning and rhythm: numbers and money → Split-Flap/Monumental/Chrome, technology → Holographic/Decode, warnings and negation → Shatter/Brutal, questions → Tunnel/Holographic, emotions → Inflate, lists → Stack. Accents are at least 3.2 s apart and never back to back. | per style |
| **Subtle — one precise move each** | | |
| Rise | Words rise out from under an invisible line (two clipping planes) and leave through its top | Swish on the accent |
| Cascade | The phrase arrives as one accelerating wave (gaps ×0.84, heavy words travel further); the spoken word lights up; the exit peels off sideways | Swish |
| Focus Pull | Real thin-lens depth of field: the camera moves over an aperture disc across sub-frames; the phrase is pulled from bokeh into focus and falls back on exit | Whoosh |
| Marker | One highlighter bar flows from word to word with the voice; the word on it turns to ink | Pop on the accent |
| Split-Flap | Letters flip through stand-ins of their own script (Cyrillic, Latin, digits) on dark tiles | Tick |
| Decode | Letters cycle through random symbols at 24/s and lock one by one with a flash; dissolve back to noise on exit | Glitch on the accent |
| **Bold 3D** | | |
| Monumental 3D | Deep extruded Unbounded letters rise from lying flat; slow camera orbit; camera shake on the accent | Bass Impact |
| Liquid Chrome | Metal letters (studio sky environment), liquid vertex deformation that settles | Swish, Whoosh |
| Brutal Kinetic | Full-measure justified Oswald blocks, vertical and diagonal compositions, cut-the-curve slides, accent plate wipe | Swish, Slam |
| Text Tunnel | Camera flies through rings made of the phrase; words arrive from depth | Whoosh, Bass Impact |
| Shatter Impact | Words assemble from triangle shards (GPU shader) and explode on exit | Slam, Shatter |
| Luxury Editorial | Playfair italic accent in gold metal, tracked Manrope caps, mask reveals, hairline rule | Swish |
| Inflate Motion | Puffy bevelled clear-coat letters on damped springs with squash and stretch | Pop |
| Velocity | Fly-ins with inertia, 360° shutter motion blur, speed streaks | Whoosh, Swish |
| Infinite Stack | Echo layers into depth with camera parallax | Whoosh, Riser |
| Holographic | Iridescent glass letters, neon edges with bloom, projection glitch | Glitch |

Controls: intensity, 3D depth, font (7 bundled fonts with Cyrillic), text and accent colour (or the style's palette), position (auto/top/centre/bottom), Shorts/Reels/TikTok safe zones, face avoidance, motion blur, sound effects (on/off, volume, accents only, preview) and **Сбросить настройки Motion 3D**.

## How preview and export stay identical

- One engine (`frontend/src/motion`, three.js + opentype.js) draws both. `render(t)` is a pure function of `t`: beats, springs and shaders read only the spec and `t`; no wall clock, no frame-to-frame state.
- **Preview:** the time comes from the montage player's video (`video.currentTime` mapped to the timeline) and is snapped to the project's frame grid (`floor(t·fps)/fps`). Pause, scrubbing and the 0.5×–2× speed control therefore show the exact export frame.
- **Export:** the montage render job builds the spec on the server (`motion_spec`: words from `timeline_words`, size, fps, settings, face track) and publishes an overlay task. The app window (`MotionRenderService`, mounted while a montage render is queued) claims it, renders frame *n* at *t = n/fps* at 1080×1920 / 1920×1080, and streams straight-alpha RGBA (only the rows that contain pixels) to `/api/motion/tasks/*/frames`. FFmpeg encodes a transparent QuickTime Animation layer, cached by the spec hash (newest 6 kept), and the montage render overlays it. If the window closes, the task is offered again after 90 s; without a window the job stops after 20 min with an explanation.
- **Sound effects** are synthesised once by `backend/motion.py` (numpy, fixed seeds). The engine computes the events and their gains (6 dB lower when a word is being spoken, never two within 0.16 s); the preview plays them through the montage Web Audio clock, the export mixes the same events into one WAV that joins the montage mix before loudness normalisation.
- **Faces:** OpenCV Haar detection every 0.4 s per clip, mapped through the montage framing (blur/fit/fill), cached per clip; the layout picks the zone that leaves faces uncovered.

## Russian text

Emphasis uses Russian stems (деньг-, никогд-, ошибк-…), stop-words (prepositions are never left hanging at the end of a phrase), numbers, slow articulation and pauses. Long words are hyphenated after a vowel (never before ь/ъ/й) instead of being shrunk; trailing commas and full stops are dropped. Characters outside the bundled fonts (CJK, Devanagari, emoji) fall back to the system font on a textured plane, so other languages keep working.

## Checks

- `tests/test_motion.py`: deterministic SFX at −3 dBFS, hit placement (±4 ms), backward-compatible plans, face mapping, the overlay task protocol with a simulated window, composite + cache reuse, failure reporting.
- Browser QA on a real Russian ElevenLabs voiceover over phone footage: all 10 styles, export 1080×1920 at 30 fps (1170 frames, ~32 s) and 60 fps (2340 frames), preview frame = MP4 frame at the same time, pause after 1.5× playback = scrub to the same time (pixel-identical), SFX onsets within 5 ms of their frames.
