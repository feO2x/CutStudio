# AGENTS.md — Video Cutting Playbook & Repo Guide

This repository contains **CutStudio** (ASP.NET Core `.NET 11` backend + React/Vite/TypeScript/SCSS frontend) and serves as a reusable local workspace for cutting raw recordings (presentations, talks, tutorials) into publishable `.mp4` files.

Raw videos, `.work/` caches, `models/`, and `exports/` are all gitignored. Never commit media files or generated artifacts.

---

## 1. Prerequisites & Environment

Expected local tools on macOS (Apple Silicon):
- `ffmpeg` / `ffprobe` (`brew install ffmpeg`) — note: standard Homebrew `ffmpeg` does **not** include the `drawtext` filter.
- `whisper-cli` (`brew install whisper-cpp`)
- GGML Whisper model (e.g. `ggml-large-v3-turbo-q5_0.bin`) located in `~/.cache/whisper-cpp/` or `./models/` (or set via `WHISPER_MODEL_PATH`).
- `.NET 11 SDK` (`server/VideoCutter.Server.csproj`) and `Node.js 22+` (`web/`).

---

## 2. Workspace Layout & Slug Convention

- Place source videos (`.mp4`, `.mov`, `.mkv`, `.webm`, `.m4v`) in the repository root.
- Per-video working files live in `.work/<slug>/`:
  - `metadata.json` — cached `ffprobe` info
  - `audio-16k.wav` / `audio-16k-norm.wav` — 16 kHz mono WAV for Whisper
  - `whisper-raw.json` / `whisper-raw.srt` — raw `whisper-cli` outputs
  - `transcript.json` — cleaned word-level transcript consumed by the UI
  - `waveform.json` — normalized 10 peaks/sec waveform data
  - `filmstrip/` — `manifest.json` + `thumb_XXXX.jpg`
  - `cuts.json` — **shared source of truth** read and written by both AI agents and the CutStudio UI
- Rendered videos are written to `exports/<original-stem>-cut.mp4`.

### Video `<slug>` calculation (`MediaWorkspace.ToVideoId`)
Because macOS filenames can use NFD decomposed Unicode (e.g. `u\u0308` vs `ü`), the app normalizes filenames to NFC, strips the extension, transliterates German umlauts (`ä→ae`, `ö→oe`, `ü→ue`, `ß→ss`), strips other diacritics, lowercases, and replaces non-alphanumeric runs with `-`.
- Example: `2026-11-01-Level-Up-Verantwortung-übernehmen.mp4` → `2026-11-01-level-up-verantwortung-uebernehmen`
- When scripting in shell on macOS, glob or discover the exact filename from disk instead of hardcoding NFC umlauts.

---

## 3. End-to-End Agent Workflow for Cutting a New Video

Always keep the original video untouched. Follow this sequence for clean, broadcast-quality cuts:

### Step 1: Probe video & audio levels
```bash
ffprobe -v error -show_format -show_streams "<video>"
ffmpeg -y -hide_banner -loglevel error -i "<video>" -vn -acodec pcm_s16le -ar 16000 -ac 1 ".work/<slug>/audio-16k.wav"
ffmpeg -hide_banner -i ".work/<slug>/audio-16k.wav" -af "volumedetect" -f null - 2>&1 | grep -E "mean_volume|max_volume"
```
- If `max_volume` is below `-12 dB` (quiet recording), create a gain-boosted copy **for Whisper & silence analysis only** so peaks sit near `-4 dB` (e.g., `+12 dB` for a `-16 dB` peak):
  ```bash
  ffmpeg -y -hide_banner -loglevel error -i ".work/<slug>/audio-16k.wav" -af "volume=12dB" ".work/<slug>/audio-16k-norm.wav"
  ```
- Also note quiet recordings so you can enable `"normalizeAudio": true` in `cuts.json` (or ask the user).

### Step 2: Transcribe with `whisper-cli`
Run local Metal-accelerated transcription with full JSON (`-ojf`) and SRT (`-osrt`). Set `-l de` for German, `-l en` for English, or `-l auto`:
```bash
whisper-cli \
  -m ~/.cache/whisper-cpp/ggml-large-v3-turbo-q5_0.bin \
  -f ".work/<slug>/audio-16k-norm.wav" \
  -l de \
  -ojf -osrt -pp \
  -of ".work/<slug>/whisper-raw"
```
Read the **entire** `whisper-raw.srt` from start to finish — never skim only the beginning/end.

### Step 3: Detect long silences & visual scene changes
Audio alone misses visual mistakes (like accidentally clicking to the wrong slide and back!). Run both:
```bash
# Long pauses (adjust noise threshold relative to mean_volume; -38dB works well on normalized speech)
ffmpeg -hide_banner -i ".work/<slug>/audio-16k-norm.wav" -af "silencedetect=noise=-38dB:d=1.0" -f null - 2>&1 | grep silence_

# All slide/camera scene changes across the whole video
ffmpeg -hide_banner -i "<video>" -vf "fps=2,select='gt(scene,0.08)',showinfo" -f null - 2>&1 \
  | grep "pts_time:" | sed -E 's/.*pts_time:([0-9.]+).*/\1/'
```
Look out for pairs of scene changes 1–3 seconds apart during a silence — they are often accidental slide flips.

### Step 4: Visually & acoustically verify every candidate cut
Before choosing exact cut timestamps:
1. **Visual check:** Extract compact tiled contact sheets around intro, outro, retakes, and long pauses, then inspect the JPEG images directly:
   ```bash
   ffmpeg -y -hide_banner -loglevel error -ss <start> -t <dur> -i "<video>" \
     -vf "fps=<fps>,scale=320:180,tile=4x4" -frames:v 1 "/tmp/inspect_<name>.jpg"
   ```
   - For **intro**, start after the speaker finishes adjusting hair/posture/props and is composed facing the camera, leaving ~`1.0s` of calm video for the fade-in from black before the first spoken word.
   - For **outro**, hold ~`1.5–2.2s` after the closing sentence while the speaker holds a calm expression for the fade-out to black, cutting **before** they lean/reach/step away to stop recording.
   - For **studio transitions** (e.g., cross-dissolve from fullscreen camera to slides+PiP), preserve the dissolve intact and cut immediately after it finishes rather than mid-dissolve.
   - For **accidental slide flips**, check 5 fps frames so the cut starts strictly *before* the wrong slide appears.
2. **Audio envelope check:** Inspect 100 ms RMS audio buckets (via Python `wave` on `audio-16k-norm.wav`) around every cut start and end so boundaries land in clean silence troughs (`< -50 dB`) without clipping breaths, consonants, or trailing reverb.

### Step 5: Editorial judgment (what to cut vs. keep)
- **Cut:**
  - Pre-talk setup, mic/camera checks, discarded takes, "Action!" cues (`category: "intro"`)
  - Stumbles, false starts, and incomplete sentences followed by a clean retake (`category: "mistake"`)
  - Accidental slide flips, screen glitches, or technical hiccups (`category: "technical"`)
  - Mid-recording pauses, side conversations, people entering/leaving (`category: "off-topic"`)
  - Unusually long dead-air silences (typically `> 5s` on a static slide while reading notes), trimmed down to a natural `~1.5s` breath (`category: "pause"` — clearly note in `reason` that it's optional/toggleable)
  - Post-talk movement / turning off the camera (`category: "outro"`)
- **Keep:**
  - Natural 1–3s breathing pauses and intentional slide transitions
  - Section divider slides and rhetorical pauses
  - Minor natural phrasing that isn't retaken (avoid jarring jump cuts)

### Step 6: Write `.work/<slug>/cuts.json`
Write the proposed cuts in the exact schema used by CutStudio:
```json
{
  "version": 1,
  "videoFileName": "2026-11-01-Level-Up-Verantwortung-übernehmen.mp4",
  "updatedAtUtc": "2026-12-06T18:15:00Z",
  "summary": "Brief high-level summary of the edit shown at the top of the Cuts panel.",
  "settings": {
    "fadeInSeconds": 1.0,
    "fadeOutSeconds": 1.5,
    "fadeAudio": true,
    "cutAudioFadeMs": 25,
    "normalizeAudio": true,
    "encoder": "libx264",
    "crf": 23
  },
  "cuts": [
    {
      "id": "cut-intro",
      "start": 0.0,
      "end": 75.1,
      "enabled": true,
      "category": "intro",
      "label": "Short human-readable label",
      "reason": "Clear explanation of what is removed and why the timestamps were chosen.",
      "source": "ai"
    }
  ]
}
```
- Valid `category` values: `intro`, `outro`, `mistake`, `technical`, `off-topic`, `pause`, `filler`, `custom`.
- Recommended default `settings`:
  - `encoder: "libx264"`, `crf: 23` — ideal for talks/slides (keeps text razor-sharp and produces ~70–85% smaller files than fixed-bitrate encodes while keeping universal H.264 compatibility).
  - `fadeInSeconds: 1.0`, `fadeOutSeconds: 1.5`, `fadeAudio: true`, `cutAudioFadeMs: 25` (prevents clicks/pops at splices).
  - `normalizeAudio: true` when the source recording is quiet (`mean_volume < -28 dB`), applying EBU R128 `-16 LUFS` normalization (`loudnorm=I=-16:TP=-1.5:LRA=11`) before the final audio fade-in/out.

### Step 7: Pre-warm UI assets & render through the backend
Use CutStudio's ASP.NET Core backend to generate cached UI assets and render the export rather than hand-crafting ad-hoc `ffmpeg` commands — this ensures the exported file matches what the user sees in the UI:

```bash
# Ensure frontend is built into server/wwwroot/ if web/ changed
# cd web && npm run build && cd ..
dotnet build server/VideoCutter.Server.csproj -v minimal
dotnet run --no-build --project server/VideoCutter.Server.csproj &
SERVER_PID=$!
# Wait for http://localhost:5080/api/health, then:
curl -fsS "http://localhost:5080/api/videos/<slug>/transcript" > /dev/null   # auto-converts whisper-raw.json -> transcript.json
curl -fsS "http://localhost:5080/api/videos/<slug>/waveform" > /dev/null
curl -fsS "http://localhost:5080/api/videos/<slug>/filmstrip" > /dev/null
# Start export and follow SSE progress on /api/jobs/<jobId>/events:
curl -fsS -X POST "http://localhost:5080/api/videos/<slug>/export" -H "Content-Type: application/json" -d '{}'
# Stop temporary server when finished so port 5080 stays free for the user
kill $SERVER_PID
```

### Step 8: Verify the rendered output & clean up
Always verify the rendered file in `exports/` before finishing:
1. `ffprobe` — confirm expected edited duration, matching video/audio stream durations (within ~40 ms), `1080p` / original fps / `yuv420p` / `bt709`, and reasonable file size.
2. Loudness check (if `normalizeAudio: true`):
   ```bash
   ffmpeg -hide_banner -i "exports/<out>.mp4" -vn -af "volumedetect,ebur128=peak=true" -f null - 2>&1 \
     | grep -E "mean_volume|max_volume|I:|LRA:|Peak:" | tail -n 10
   ```
   Confirm integrated loudness near `-16 LUFS` and peak `<= -1.0 dBFS` (no clipping).
3. Visual spot-check — extract frames at the fade-in (`0–1.5s`), fade-out (last `2.5s`), any tricky splices (e.g., slide-flash removals), and a dense text slide at full resolution to verify sharpness.
4. Remove temporary `/tmp` inspection images and any ad-hoc scratch files inside `.work/<slug>/`.

---

## 4. Developing CutStudio (Important Implementation Notes)

- **Build & run:**
  - Frontend (builds into gitignored `server/wwwroot/`): `cd web && npm run build`
  - Backend (.NET 11): `dotnet build server/VideoCutter.Server.csproj` / `dotnet run --project server/VideoCutter.Server.csproj`
  - Styling uses **SCSS** (no Tailwind). Keep stylesheets modular under `web/src/styles/`.
- **Avoid these known pitfalls:**
  - **`.gitignore` case-sensitivity on macOS:** Keep `/.work/`, `/exports/`, `/models/` root-anchored so `models/` never accidentally ignores `server/Models/`.
  - **FFmpeg 9+ options:** Pass `-filter_complex` directly via `ProcessStartInfo.ArgumentList` (FFmpeg 9 removed `-filter_complex_script`), and do not use deprecated `-vsync` flags.
  - **Fast filmstrips:** Keep `-skip_frame nokey` in `FfmpegService.GetOrGenerateFilmstripAsync` (~4s vs ~80s for a 20-minute 1080p clip).
  - **SSE JSON format:** Always serialize `/api/jobs/{jobId}/events` payloads with `MediaWorkspace.CompactJsonOptions` (`WriteIndented = false`); multiline JSON breaks `data:` SSE framing.
  - **`GET` + `HEAD` routes & API fallback:** Media endpoints (`/stream`, `/filmstrip/{index}`, `/exports/{fileName}`) must accept both `GET` and `HEAD`, and `app.Map("/api/{**rest}", ...)` must remain before `app.MapFallbackToFile("index.html")` so unknown API calls never return `index.html`.
  - **Export file size:** Never enforce a high fixed `-b:v` floor on slide/talking-head recordings; use constant-quality (`libx264 -crf` or `h264_videotoolbox -q:v`) and cap AAC bitrate to the source audio bitrate (`96k–192k`).
