# CutStudio — Local AI-Assisted Video Cut Reviewer

A lightweight, local iMovie-style video cutting and review studio built with **ASP.NET Core (.NET 11)** and **React + Vite + TypeScript + SCSS**.

Drop any `.mp4` / `.mov` / `.mkv` file into the repository root (all video files, `.work/` caches, `models/`, and `exports/` are gitignored), transcribe locally with `whisper-cpp`, inspect or adjust proposed cuts with live cut-skipping playback and black fade-in/out previews, and export frame-accurate MP4s via `ffmpeg`.

## Prerequisites (macOS / Apple Silicon)

- [.NET 11 SDK](https://dotnet.microsoft.com/)
- [Node.js 22+](https://nodejs.org/)
- `ffmpeg` & `whisper-cpp`:
  ```bash
  brew install ffmpeg whisper-cpp
  ```
- A GGML Whisper model (stored in `~/.cache/whisper-cpp/` or `./models/`):
  ```bash
  mkdir -p ~/.cache/whisper-cpp
  curl -L -o ~/.cache/whisper-cpp/ggml-large-v3-turbo-q5_0.bin \
    https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
  ```

## Quick Start

### Single-command run (production build served by ASP.NET Core)
```bash
cd web && npm install && npm run build && cd ..
dotnet run --project server/VideoCutter.Server.csproj
```
Then open **http://localhost:5080**.

### Development mode (Vite HMR + ASP.NET Core API)
In terminal 1:
```bash
dotnet run --project server/VideoCutter.Server.csproj
```
In terminal 2:
```bash
cd web && npm run dev
```
Then open **http://localhost:5173** (proxies `/api` to `http://localhost:5080`).

## Features

- **Preview Cut vs. Original playback**: Automatically skips enabled cuts during playback and previews **fade-in from black** and **fade-out to black** (video + audio) in real time.
- **iMovie-style zoomable timeline**: Virtualized filmstrip thumbnails, retina audio waveform, fade-in/out ramps, draggable cut boundary handles (with live frame scrubbing), and `Shift+Drag` cut painting.
- **Synced Whisper transcript**: Searchable transcript with playhead auto-follow, inline cut indicators, click-to-seek, and one-click segment cutting.
- **One-click Transition Preview**: Click ▶ on any cut card (or double-click on the timeline) to play starting 2 seconds before the cut across the splice.
- **Frame-accurate FFmpeg Export**: Multi-input fast seeking + `trim`/`atrim`, micro audio fades (`25ms`) at internal splices to prevent clicks, configurable fade-in/out to black, optional EBU R128 loudness normalization, and Apple Silicon `h264_videotoolbox` or `libx264` encoding with live SSE progress.
- **Agent-friendly `cuts.json`**: Stored per video in `.work/<video-slug>/cuts.json` so both the UI and AI assistants can inspect, propose, and refine edits.

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / Pause |
| `←` / `→` | Seek ±1s (`Shift` for ±5s) |
| `,` / `.` | Step ±1 frame |
| `[` / `]` | Mark In / Out at playhead |
| `C` | Cut marked In→Out range (or add cut at playhead) |
| `P` | Toggle **Preview Cut** / **Original** mode |
| `⌘Z` / `⌘⇧Z` | Undo / Redo |
| `Delete` / `Backspace` | Delete selected cut |
| `⌘ + Scroll` | Zoom timeline |
