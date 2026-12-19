# VDS Shorts Factory: features, use cases and limits

VDS Shorts Factory is a free, open-source (MIT) video editing studio for social media video. It turns long videos into YouTube Shorts, Instagram Reels and TikTok clips, edits vertical videos on a timeline, adds animated captions and records AI voiceover. It runs on your own computer: the interface opens in your browser, and processing happens locally unless you connect a cloud service yourself.

- Website: <https://shorts-factory.xyz/en/>
- Source code and installer: <https://github.com/uladzislaududarau/vds-shorts-factory>
- Downloads: <https://github.com/uladzislaududarau/vds-shorts-factory/releases/latest>

## Key facts

| Question | Answer |
|---|---|
| What is it? | A local video studio for Shorts, Reels and TikTok: clipping, editing, captions, voiceover |
| Price | Free. No subscription, no credits, no account in the app |
| Watermark | None |
| License | MIT, open source |
| Platforms | macOS (Apple Silicon and Intel), Windows 10/11 64-bit, Linux x86_64 and ARM64 |
| Where video is processed | On your computer. Cloud AI is optional, uses your own API key and asks for consent |
| Free AI voiceover | VoxCPM2, local, on Apple Silicon Macs with macOS 14 or later |
| Formats | 9:16, 16:9, 1:1, 4:5 at 30 or 60 fps |
| Interface languages | English, Russian, Spanish, Portuguese, French, German, Italian, Turkish, Chinese, Japanese, Korean, Hindi |

"Free" refers to the application. Optional third-party services (OpenAI, Google Gemini, ElevenLabs) are billed by those providers to your own key.

## Who it is for

- **Creators and bloggers** who publish Shorts, Reels and TikToks regularly and do not want a monthly editor subscription.
- **Podcast and interview producers** who need to cut long recordings into short vertical clips with captions.
- **SMM specialists and agencies** who prepare many clips for clients and prefer to keep source footage on their own machines.

## Turn long videos into Shorts, Reels and TikToks

1. Import a YouTube link (with your usage rights) or a local MP4, MOV, MKV or WebM file.
2. Speech is transcribed on your computer with Whisper (MLX Whisper on Apple Silicon, faster-whisper on other systems).
3. The app proposes highlight moments. You set the minimum and maximum duration and how many candidates you want.
4. Review each candidate against the original, adjust the start and end, then render.

Highlight selection works locally without any API key: it ranks moments by phrases, pauses, speech density and language features. It is a heuristic, so review the results. If you want model-based selection, connect your own OpenAI or Gemini key.

### Vertical framing (9:16)

Clip Studio offers face tracking, centre crop, the full frame on a blurred background, a left/right split screen and manual positioning. It is useful for turning horizontal interviews and podcasts into vertical video.

### Batch export

Select up to 100 clips, set one format, frame rate, framing and caption style, and download them as a ZIP.

## Video editor for social media (Montage)

On the website: [Video editor for social media](https://shorts-factory.xyz/en/social-media-video-editor/).

A timeline editor for assembling a video from several sources:

- up to 40 clips and ten minutes of output;
- trim, reorder, set the volume of each clip;
- audio tracks for music, voiceover and your own files (MP3, WAV, M4A, AAC, OGG, FLAC);
- automatic lowering of music under the voice;
- 9:16 (1080×1920), 16:9 (1920×1080), 1:1 (1080×1080) or 4:5 (1080×1350), 30 or 60 fps;
- SRT subtitles saved next to the video.

Montage uses direct cuts. It does not have transitions, video effects or keyframes. See the [montage guide](MONTAGE.md).

## Animated captions and subtitles

On the website: [Animated captions](https://shorts-factory.xyz/en/animated-captions/).

- Captions are built from the words actually spoken in your video or voiceover, with word-level timing.
- Five caption templates: bold accent, word box, one word, minimal and neon.
- 17 Motion 3D caption styles, including Smart Cinematic, Liquid Chrome, Brutal Kinetic, Text Tunnel, Shatter Impact and Holographic.
- Seven bundled fonts with Cyrillic support. Chinese, Japanese, Korean and Devanagari text uses a system font.
- Safe zones for Shorts, Reels and TikTok, and face avoidance so captions do not cover the speaker.
- Motion 3D is rendered on your computer, with no API and no paid service. The preview matches the exported MP4.
- Edit caption text phrase by phrase; export SRT or ASS.

See [Motion 3D captions](MOTION_3D.md).

## Free AI voiceover in your own voice (local VoxCPM2)

On the website: [Free AI voiceover](https://shorts-factory.xyz/en/free-ai-voiceover/).

On Apple Silicon Macs with macOS 14 or later, the app can read your script in a voice cloned from a short sample, using the VoxCPM2 model on your own computer.

- Record or upload 3–30 seconds of speech as the sample.
- No API key, no per-character billing, no monthly quota: generate as many takes as you like.
- Each generation accepts up to 1,000 characters.
- Save up to 20 named voices in **My voices**.
- Every take is kept in the montage history.
- The engine and model are installed from inside the app, about 3 GB, once.

Clone only your own voice or a voice whose owner has given you permission. On Windows, Linux and Intel Macs the local engine is not available; ElevenLabs voiceover works there with your own key.

### ElevenLabs voiceover and AI music (optional, paid)

With your own ElevenLabs key you can use Eleven v4, v3, Multilingual v2 or Flash voices (up to 5,000 characters per montage voiceover), generate music that matches the length of the edit, and replace the soundtrack of finished clips.

## Publish to YouTube on a schedule

Connect your channel with your own Google OAuth file, select ready videos and schedule them. Automatic publishing is available for YouTube only. For TikTok and Instagram Reels, export the file and upload it yourself. See the [publishing guide](YOUTUBE_PUBLISHING.md).

## Privacy

- Source videos, projects and keys stay on your computer.
- Only the studio's own window and tools can use its local server.
- Nothing is sent to OpenAI, Gemini or ElevenLabs without your key and consent.
- Exported MP4 files have user metadata tags removed.

## Open-source alternative to OpusClip

On the website: [OpusClip alternative](https://shorts-factory.xyz/en/opusclip-alternative/).

Both tools make short clips from long videos. They work differently: OpusClip is a hosted service with a free tier and paid plans, while VDS Shorts Factory is free software you install and run yourself.

| | VDS Shorts Factory | OpusClip free plan |
|---|---|---|
| Price | Free | $0 with 60 credits per month |
| Watermark | None | Yes |
| Where it runs | Your computer | Online service |
| Source code | Open (MIT) | Closed |
| Setup | Install once, about 5 GB of disk space | Nothing to install |
| Highlight ranking | Local heuristics, or your own OpenAI / Gemini key | Built into the service |

OpusClip details are from its [official pricing page](https://www.opus.pro/pricing), checked in December 2026; plans change, so check the current terms. Choose OpusClip if you want nothing to install. Choose VDS Shorts Factory if you want no watermark, no credit limit and your footage on your own machine.

## Questions people ask

**Is there a free video editor for Reels and Shorts without a watermark?**
Yes. VDS Shorts Factory exports without a watermark, and the application is free and open source.

**How do I turn a podcast into Shorts for free?**
Import the episode or its YouTube link, let the app transcribe it and propose highlights, pick the moments, choose a 9:16 crop and a caption style, and export.

**Is there a free AI voice generator without limits that runs offline?**
The local VoxCPM2 engine has no quota and no per-request fee. It needs an Apple Silicon Mac with macOS 14 or later, and an internet connection once to install it.

**Can it add animated subtitles automatically?**
Yes. Speech is recognized on your computer, and you choose from five caption templates or 17 Motion 3D styles.

**Does it work on Windows and Linux?**
Yes, through the command-line installer. The local VoxCPM2 voiceover is the exception: it is for Apple Silicon Macs.

**Do I need to upload my videos anywhere?**
No. Local processing is the default.

## Install

macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/uladzislaududarau/vds-shorts-factory/main/install.sh | bash
```

Windows 10/11 (PowerShell):

```powershell
irm https://raw.githubusercontent.com/uladzislaududarau/vds-shorts-factory/main/install.ps1 | iex
```

A native DMG for Apple Silicon Macs (macOS 26.2 or later) is on the [releases page](https://github.com/uladzislaududarau/vds-shorts-factory/releases/latest). Full requirements and uninstall steps are in the [README](../README.md).

## More documentation

[User guide](USER_GUIDE.md) · [Montage](MONTAGE.md) · [Motion 3D captions](MOTION_3D.md) · [YouTube import](YOUTUBE.md) · [YouTube publishing](YOUTUBE_PUBLISHING.md) · [AI connections](AI_CONNECTIONS.md) · [Troubleshooting](TROUBLESHOOTING.md)
