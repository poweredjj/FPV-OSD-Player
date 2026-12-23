# FPV OSD Player

A 100% client-side, GPU-accelerated web player and video exporter for **BetaFPV P1 / ArtLynk**, **Walksnail Avatar**, and **Caddx Ascent** FPV DVR recordings. Runs directly in the browser with zero server uploads and is ready for static deployment on Vercel.

Repository: [https://github.com/poweredjj/FPV-OSD-Player](https://github.com/poweredjj/FPV-OSD-Player)

---

## Features

- **Real-Time Browser Playback**: Synchronizes flight controller OSD glyph streams and `.srt` telemetry over MP4 video using hardware decoding and `requestVideoFrameCallback`.
- **BetaFPV P1 / ArtLynk Embedded OSD Extraction**: Automatically scans H.264/H.265 `user_data_unregistered` SEI NAL units directly inside MP4 recordings to extract embedded Betaflight OSD timelines (no external `.osd` file needed).
- **Standalone `.osd` & `.srt` Support**: Parses Walksnail 40-byte `.osd`, `MSPOSD`, raw MSP DisplayPort streams, and Walksnail/BetaFPV `.srt` files with graphical OSD-style signal bars and selective field masking.
- **Multi-File Drag & Drop**: Drop `.mp4`, `.osd`, `.srt`, and `.png` font files together (picks the first alphabetically per type; switching to a different MP4 automatically clears stale OSD/SRT files).
- **Firmware Profiles**: Switch between **Betaflight** (default), **INAV**, **ArduPilot**, **KISS**, and **Quicksilver** in the top bar.
- **Built-in SNEAKY_FPV HD Fonts**: Ships with **Europa** as default alongside 10 additional SNEAKY_FPV variants (`Ascent`, `Blinder`, `Clash`, `Conthrax`, `DJI`, `Hemi`, `Neue`, `Nexus`, `Scribble`, `Sphere`) across `720p`, `1080p`, `1440p`, and `2160p` sheets (Regular & Night editions), plus custom `.png` font upload cached in IndexedDB and progressive mipmapped antialiasing.
- **Local GPU Video Export & Batch Queue**: Hardware-accelerated **WebCodecs** (`H.264 / AVC` default or `H.265 / HEVC` MP4 with AAC audio passthrough via `mp4-muxer`), 1440p upscaling, interactive OSD cell masking, and a batch rendering queue with multi-file export.

---

## Quick Start

```bash
npm install
npm run dev
```

Build static production output (for Vercel or any static host):

```bash
npm run build
```

---

## Credits

- **[poweredjj/FPV-OSD-Player](https://github.com/poweredjj/FPV-OSD-Player)** — Client-side web player and GPU video exporter based on the open-source `walksnail-osd-tool` ecosystem.
- **[avsaase/walksnail-osd-tool](https://github.com/avsaase/walksnail-osd-tool)** — Original Walksnail OSD tool, `.osd`/`.srt` format parsing, and rendering methodology.
- **[ksielick/walksnail-osd-tool](https://github.com/ksielick/walksnail-osd-tool)** — ArtLynk / BetaFPV P1 SEI OSD extraction logic (`artlynk.rs`), firmware detection, and multi-page font atlas geometry rules.
- **[SNEAKY_FPV](https://sites.google.com/view/sneaky-fpv/)** (Shannon M Baker) — Built-in HD OSD font packs (`Europa` default, `Ascent`, `Blinder`, `Clash`, `Conthrax`, `DJI`, `Hemi`, `Nexus`, `Scribble`, `Sphere` across `720p`, `1080p`, `1440p`, and `2160p`, including Night and Moonlight editions).

### Community, Firmware & Open-Source Font Packs

- **[Neue (WS-Neue) by Kw0ngk4n](https://github.com/Kw0ngk4n/WS-Neue)** (`CC-BY-SA 4.0`)
- **[Material OSD by Knifa](https://github.com/Knifa/material-osd)** (`CC-BY-SA 4.0 / GPL-3.0`)
- **[Vicewize Colorized by Matt Renshaw (vicewize)](https://github.com/vicewize/vicewizeosdfontset)** (`GPL-3.0`)
- **[EVilm1 OSD by EVilm1](https://github.com/EVilm1/EVilm1-OSD-Font)** (`GPL-3.0`)
- **[WTFOS Classic (fpv-wtf)](https://github.com/fpv-wtf/msp-osd)** (`GPL-3.0`)
- **[UbuntuMono HD by OpenIPC (msposd)](https://github.com/OpenIPC/msposd)** (`GPL-3.0`)
- **[HDZero Community (hdzero-osd-font-library)](https://github.com/hd-zero/hdzero-osd-font-library)** (`Community`) — VisionPlus (`gjs / TSP`), Ligen Rainbow (`Ligen`), Team BBL (`johhngoblin`), Minimal 512 / Quicksilver (`bkleiner`), Minimal & Minimal Synthwave (`ondrascz`), Graffiti (`slappyfpv`), and EmuFlight Stock (`EmuFlight`).
- **[Betaflight & INAV Configurator Official Analog Fonts](https://github.com/betaflight/betaflight-configurator)** (`GPL-3.0`) — Official, Bold, Clarity, Digital (7-Segment), Extra Large, Impact, Impact Mini, Large, and Vision.
- **[Mainframe by dukeflipchart](https://github.com/dukeflipchart/mainframe-font)** (`Community`)
- **[Retro & Terminal Fonts (rotordeck/osd-fonts)](https://github.com/rotordeck/osd-fonts)** (`CC0 / OFL / MIT / CC-BY-SA`) — Boxy Bold (`Clint Bellanger`), Cozette (`slavfox`), IBM BIOS & IBM VGA 8×16 (`VileR`), KenPixel (`Kenney`), MBF Big (`OpenGameArt`), Monocraft (`IdreesInc`), Public Pixel (`GGBotNet`), Spleen 8×16 (`Frederic Cambus`), Terminus 16 (`Dimitar Zhekov`), Unscii 8 (`viznut`), and Victoria Bold (`GrafX2`).
- **Walksnail Stock** (`Caddx / Walksnail`) — Bundled stock Betaflight font sheets.

---

## License

- **Application Source Code**: Licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see [`LICENSE`](./LICENSE).
- **Font Assets (`public/fonts/sneaky-fpv/`)**: Copyright © Shannon M Baker (**SNEAKY_FPV**), distributed under the **SNEAKY_FPV HD Font Licence (Community Use)** — free for personal, non-commercial FPV use (see [`public/fonts/sneaky-fpv/LICENSE.txt`](./public/fonts/sneaky-fpv/LICENSE.txt)).
- **Community & Open-Source Font Assets (`public/fonts/community/`)**: Subject to their respective licenses listed above (`CC-BY-SA 4.0`, `GPL-3.0`, `CC0`, `OFL`, `MIT`, and community terms).
