<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="frontend/public/brand/logo-dark.png">
    <img src="frontend/public/brand/logo-light.png" alt="VDS Shorts Factory" width="360">
  </picture>
</p>

<p align="center"><b>Your local short-video studio.</b> Turn long videos into Shorts, Reels and TikToks with highlight selection, 9:16 framing, captions, editing, AI music and AI voiceover in your own voice (free on Apple Silicon Macs) or with ElevenLabs. Run the studio on your own computer.</p>

<p align="center"><a href="https://shorts-factory.xyz/en/"><b>Website</b></a> · <a href="https://github.com/uladzislaududarau/vds-shorts-factory/releases/latest"><b>Download</b></a> · <a href="docs/FEATURES.md"><b>All features and use cases</b></a></p>

VDS Shorts Factory is a free, open-source video editor for social media video and an alternative to online clipping services such as OpusClip: long video to Shorts, vertical 9:16 editing, animated captions and local AI voiceover, with no watermark and no subscription.

## Installation

**macOS and Linux:** open Terminal, paste this command and press Enter:

```sh
curl -fsSL https://raw.githubusercontent.com/uladzislaududarau/vds-shorts-factory/main/install.sh | bash
```

**Windows 10/11:** open PowerShell from the Start menu, paste this command and press Enter:

```powershell
irm https://raw.githubusercontent.com/uladzislaududarau/vds-shorts-factory/main/install.ps1 | iex
```

The installer downloads Python, FFmpeg and Node.js, creates a shortcut and opens the studio in your browser at **http://127.0.0.1:8765**. Administrator privileges, Homebrew and Xcode are not required. Allow roughly 5–15 minutes for the first installation; slow connections can take longer.

**After installation, launch it like any other app:** use VDS Shorts Factory in Applications or Launchpad on Mac, the desktop or Start menu shortcut on Windows, or the application menu on Linux. The server status appears in the top-right corner. Use **Start** if the server is stopped.

**To update,** run the same installation command again. Your videos, projects and keys are preserved.

The installer works only in its own folder: it installs into a new or empty folder (`SHORTS_FACTORY_HOME` on macOS/Linux, `$env:VDS_HOME` on Windows), updates its own installation, and leaves any other folder unchanged with an explanation. Update and uninstall never touch files that are not the studio's, including through links.

<details>
<summary><b>Uninstall</b></summary>

macOS / Linux (keeps videos and projects; add `--purge` to remove all application data):

```sh
curl -fsSL https://raw.githubusercontent.com/uladzislaududarau/vds-shorts-factory/main/install.sh | bash -s -- --uninstall
```

Windows (use `purge` instead of `uninstall` to remove all application data):

```powershell
$env:VDS_ACTION='uninstall'; irm https://raw.githubusercontent.com/uladzislaududarau/vds-shorts-factory/main/install.ps1 | iex
```

</details>

## System requirements

| Component | Requirement |
|---|---|
| macOS | Apple Silicon (M1 or later) or Intel |
| Windows | Windows 10 or 11, 64-bit Intel/AMD |
| Linux | x86_64 or ARM64, glibc 2.28+ (Ubuntu 20.04+, Debian 10+, Fedora 29+) |
| Storage | Approximately 5 GB for the application, plus space for videos |

On Apple Silicon, MLX Whisper transcribes speech using the GPU. Other systems use faster-whisper on the CPU, which is slower. These requirements describe the command-line installer; native DMG builds have their own compatibility requirements.

## Features

- **Import:** YouTube URLs or MP4, MOV, MKV and WebM files.
- **Highlight selection:** local processing or OpenAI / Gemini with your own key and explicit consent.
- **Clip Studio:** 9:16 framing with face tracking, word-level captions and text corrections.
- **Montage:** combine and trim videos on a timeline with up to eight audio layers. Choose the format (9:16, 16:9, 1:1, 4:5), framing, frame rate and quality right above the preview, and generate ElevenLabs music to match the edit.
- **Motion 3D captions:** 17 animated caption styles; the player preview matches the rendered MP4.
- **Free voiceover in your own voice (VoxCPM2):** on Apple Silicon Macs with macOS 14 or later, the local VoxCPM2 model reads your script in a voice from a 3–30 second sample. No API key and no per-request fees; it is installed from the app (about 3 GB, once). Save up to 20 named voices in **My voices**.
- **ElevenLabs voiceover:** Eleven v4, v3, Multilingual v2 or Flash with your own key, with voice tuning and captions built from the voiceover.
- **Takes:** every voiceover of a montage, local or ElevenLabs, stays in its take history: listen, rename, download or put it back on the timeline.
- **Publishing:** upload to YouTube on a schedule.
- **Private on your computer:** only the studio's own window and tools can use its local server, so other programs cannot read your projects or keys. If another program already uses port 8765, the Mac app opens on the next free port.
- **Support:** ask a question, suggest an idea or report a bug from the app. Nothing is sent until you click Send.
- **Interface languages:** English, Russian, Spanish, Portuguese, French, German, Italian, Turkish, Chinese, Japanese, Korean and Hindi.

Read the [user guide](docs/USER_GUIDE.md), [montage guide](docs/MONTAGE.md), [Motion 3D captions](docs/MOTION_3D.md), [YouTube download guide](docs/YOUTUBE.md), [publishing guide](docs/YOUTUBE_PUBLISHING.md), [OpenAI and ElevenLabs setup](docs/AI_CONNECTIONS.md), [troubleshooting guide](docs/TROUBLESHOOTING.md) or [developer documentation](docs/TECHNICAL.md).

## License

[MIT](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party components. Only process videos you have the right to use.
