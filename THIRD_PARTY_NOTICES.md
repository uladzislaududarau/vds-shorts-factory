# Third-party notices

The VDS Shorts Factory source code is MIT-licensed (see [LICENSE](LICENSE)). The logo and name «VDS Shorts Factory» belong to the author.

## Bundled in this repository (`frontend/dist`)

| Component | License |
|---|---|
| React, React DOM, scheduler | MIT |
| lucide-react (icons) | ISC and MIT (Feather) |
| @radix-ui/react-slot, @radix-ui/react-compose-refs | MIT |
| class-variance-authority | Apache-2.0 |
| clsx, tailwind-merge, Tailwind CSS | MIT |
| qrcode-generator (Kazuhiko Arase) | MIT. «QR Code» is a registered trademark of DENSO WAVE INCORPORATED |
| Inter font via @fontsource/inter (The Inter Project Authors) | SIL Open Font License 1.1 |
| three.js (Motion 3D renderer, three.js authors) | MIT |
| opentype.js (glyph outlines for Motion 3D) | MIT |
| Motion 3D fonts via @fontsource: Unbounded, Russo One, Oswald, Golos Text, Manrope, Montserrat, Playfair Display | SIL Open Font License 1.1 |

See [frontend license texts](docs/FRONTEND_LICENSES.md) for bundled libraries and fonts. The macOS package includes these texts in `licenses/frontend/`.

Motion 3D sound effects are synthesised by `backend/motion.py` (no samples). Its motion design was informed by the MIT-licensed projects [rudywizz-motion](https://github.com/Rudywizz/rudywizz-motion), [codrops-kinetic-typo](https://github.com/marioecg/codrops-kinetic-typo), [three-text](https://github.com/countertype/three-text), [captioncat](https://github.com/ItisShikhar/captioncat) and [kinetic-typography-skills](https://github.com/iart-ai/kinetic-typography-skills); no code from repositories without a license was used.

## Downloaded by the installer, not stored in this repository

Each is fetched from its publisher at a pinned version and checked against the publisher's SHA-256, under its own license:

- **FFmpeg** — LGPL/GPL static builds from [ffmpeg.martin-riedl.de](https://ffmpeg.martin-riedl.de/) (macOS, Linux) and [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) (Windows; GPLv3).
- **Node.js** — MIT, from [nodejs.org](https://nodejs.org/).
- **uv** and the Python runtime — Apache-2.0/MIT and PSF, from Astral.
- **Python packages** listed in `backend/requirements-*.lock` (FastAPI, OpenCV, MLX Whisper / faster-whisper, yt-dlp and others), from PyPI.

Whisper speech-recognition model weights are downloaded from Hugging Face on first use under their own licenses.

The optional local VoxCPM2 voiceover is installed only when the user clicks **Install VoxCPM2**, into `data/voxcpm`. Its Python packages are pinned in `workers/voxcpm/requirements.lock` and fetched from PyPI. They include [MLX Audio](https://github.com/Blaizzy/mlx-audio) (MIT) and MLX (MIT). The model weights are [`mlx-community/VoxCPM2-4bit`](https://huggingface.co/mlx-community/VoxCPM2-4bit), a conversion of [OpenBMB VoxCPM2](https://huggingface.co/openbmb/VoxCPM2) (Apache-2.0). They are fetched from Hugging Face at a pinned revision.

## Standalone macOS DMG

The native package includes third-party programs and libraries as well as this application's MIT-licensed code. Their licenses are not replaced by the application license.

- **FFmpeg and FFprobe:** the distribution build uses FFmpeg 7.1.5 with a pinned x264 revision and LAME 4.0, compiled as separate static GPLv3-or-later executables. Complete corresponding unmodified source archives, source hashes, build configurations, build script and GPL texts are included in `Contents/Resources/licenses/media/`.
- **OpenCV media libraries:** the wheel's FFmpeg libraries are replaced with an ABI-compatible FFmpeg 7.1.5 shared build under LGPLv2.1-or-later, without GPL components or external codec dependencies. Unused wheel libraries are removed by tracing actual native dependencies. The same source/build bundle covers these replacement libraries. `licenses/OPENCV-MEDIA.json` records retained and removed files. Retained libavif, libaom and libvmaf remain under their own permissive licenses; OpenCV's bundled notices and the additional VMAF notice are included.
- **Node.js:** the complete upstream Node.js distribution license, including dependency notices, is in `tools/NODE-LICENSE`.
- **CPython:** the runtime retains its upstream license. Python package licenses and metadata are preserved in the runtime and collected in `licenses/python/`, indexed by `licenses/PYTHON-PACKAGES.json`.
- **Frontend and fonts:** full package license texts are in `licenses/frontend/`, including Inter's SIL OFL.

Open **View → Third-party Licenses** in the native app to locate these files. The source-accompanied media build is required for notarized distribution builds; the local Homebrew test variant is not a public release. Build-tool sources include pkgconf for reproducibility; pkgconf is not a runtime dependency.
