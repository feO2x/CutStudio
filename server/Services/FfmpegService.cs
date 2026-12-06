using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using VideoCutter.Server.Models;

namespace VideoCutter.Server.Services;

public sealed partial class FfmpegService
{
    private readonly MediaWorkspace _workspace;
    private readonly ILogger<FfmpegService> _logger;

    public FfmpegService(MediaWorkspace workspace, ILogger<FfmpegService> logger)
    {
        _workspace = workspace;
        _logger = logger;
    }

    public static async Task<bool> IsToolAvailableAsync(string toolName, CancellationToken ct = default)
    {
        try
        {
            var psi = new ProcessStartInfo(toolName, "-version")
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true
            };
            using var proc = Process.Start(psi);
            if (proc is null) return false;
            await proc.WaitForExitAsync(ct);
            return proc.ExitCode == 0;
        }
        catch
        {
            return false;
        }
    }

    private sealed record CachedMetadata(long SizeBytes, DateTime LastModifiedUtc, VideoMetadata Metadata);

    public async Task<VideoMetadata> GetOrProbeMetadataAsync(ResolvedVideo video, CancellationToken ct = default)
    {
        var cachePath = _workspace.GetMetadataPath(video.Id);
        if (File.Exists(cachePath))
        {
            try
            {
                await using var fs = File.OpenRead(cachePath);
                var cached = await JsonSerializer.DeserializeAsync<CachedMetadata>(fs, MediaWorkspace.JsonOptions, ct);
                if (cached is not null &&
                    cached.SizeBytes == video.SizeBytes &&
                    cached.LastModifiedUtc == video.LastModifiedUtc &&
                    (cached.Metadata.AudioBitrate > 0 || cached.Metadata.AudioCodec == "none"))
                {
                    return cached.Metadata;
                }
            }
            catch
            {
                // Re-probe if cache is invalid
            }
        }

        var psi = new ProcessStartInfo("ffprobe")
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        psi.ArgumentList.Add("-v");
        psi.ArgumentList.Add("error");
        psi.ArgumentList.Add("-print_format");
        psi.ArgumentList.Add("json");
        psi.ArgumentList.Add("-show_format");
        psi.ArgumentList.Add("-show_streams");
        psi.ArgumentList.Add(video.FullDiskPath);

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start ffprobe.");
        var stdoutTask = proc.StandardOutput.ReadToEndAsync(ct);
        var stderrTask = proc.StandardError.ReadToEndAsync(ct);
        await proc.WaitForExitAsync(ct);
        var stdout = await stdoutTask;
        var stderr = await stderrTask;

        if (proc.ExitCode != 0)
            throw new InvalidOperationException($"ffprobe failed: {stderr}");

        using var doc = JsonDocument.Parse(stdout);
        var root = doc.RootElement;

        var format = root.GetProperty("format");
        var duration = ParseDouble(format, "duration");
        var bitrate = ParseLong(format, "bit_rate");

        int width = 0, height = 0, sampleRate = 48000, channels = 2;
        long audioBitrate = 0;
        double fps = 25.0;
        string videoCodec = "unknown", audioCodec = "none", colorSpace = "bt709";

        if (root.TryGetProperty("streams", out var streams))
        {
            foreach (var s in streams.EnumerateArray())
            {
                var codecType = s.TryGetProperty("codec_type", out var ctEl) ? ctEl.GetString() : null;
                if (codecType == "video" && width == 0)
                {
                    width = s.TryGetProperty("width", out var wEl) ? wEl.GetInt32() : 0;
                    height = s.TryGetProperty("height", out var hEl) ? hEl.GetInt32() : 0;
                    videoCodec = s.TryGetProperty("codec_name", out var vcEl) ? vcEl.GetString() ?? "unknown" : "unknown";
                    colorSpace = s.TryGetProperty("color_space", out var csEl) ? csEl.GetString() ?? "bt709" : "bt709";
                    fps = ParseFraction(s, "avg_frame_rate");
                    if (fps <= 0) fps = ParseFraction(s, "r_frame_rate");
                    if (fps <= 0) fps = 25.0;
                    if (duration <= 0) duration = ParseDouble(s, "duration");
                }
                else if (codecType == "audio" && audioCodec == "none")
                {
                    audioCodec = s.TryGetProperty("codec_name", out var acEl) ? acEl.GetString() ?? "aac" : "aac";
                    audioBitrate = ParseLong(s, "bit_rate");
                    sampleRate = (int)ParseLong(s, "sample_rate");
                    if (sampleRate <= 0) sampleRate = 48000;
                    channels = s.TryGetProperty("channels", out var chEl) ? chEl.GetInt32() : 2;
                }
            }
        }

        var meta = new VideoMetadata(
            Duration: Math.Round(duration, 3),
            Width: width,
            Height: height,
            Fps: Math.Round(fps, 3),
            VideoCodec: videoCodec,
            AudioCodec: audioCodec,
            Bitrate: bitrate,
            AudioBitrate: audioBitrate,
            SampleRate: sampleRate,
            Channels: channels,
            ColorSpace: colorSpace);

        var wrapped = new CachedMetadata(video.SizeBytes, video.LastModifiedUtc, meta);
        await File.WriteAllTextAsync(cachePath, JsonSerializer.Serialize(wrapped, MediaWorkspace.JsonOptions), ct);
        return meta;
    }

    public async Task<WaveformDocument> GetOrGenerateWaveformAsync(
        ResolvedVideo video,
        VideoMetadata meta,
        Action<double, string, string?>? onProgress = null,
        CancellationToken ct = default)
    {
        var waveformPath = _workspace.GetWaveformPath(video.Id);
        if (File.Exists(waveformPath))
        {
            await using var fs = File.OpenRead(waveformPath);
            var cached = await JsonSerializer.DeserializeAsync<WaveformDocument>(fs, MediaWorkspace.JsonOptions, ct);
            if (cached is not null && cached.Peaks.Length > 0)
                return cached;
        }

        onProgress?.Invoke(10, "Extracting waveform", "Decoding audio peaks with ffmpeg...");

        const int decodeRate = 4000;
        const int peaksPerSecond = 10;
        const int samplesPerBucket = decodeRate / peaksPerSecond; // 400 samples = 0.1s

        var psi = new ProcessStartInfo("ffmpeg")
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        psi.ArgumentList.Add("-hide_banner");
        psi.ArgumentList.Add("-loglevel");
        psi.ArgumentList.Add("error");
        psi.ArgumentList.Add("-i");
        psi.ArgumentList.Add(video.FullDiskPath);
        psi.ArgumentList.Add("-vn");
        psi.ArgumentList.Add("-ac");
        psi.ArgumentList.Add("1");
        psi.ArgumentList.Add("-ar");
        psi.ArgumentList.Add(decodeRate.ToString(CultureInfo.InvariantCulture));
        psi.ArgumentList.Add("-f");
        psi.ArgumentList.Add("f32le");
        psi.ArgumentList.Add("pipe:1");

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start ffmpeg for waveform.");
        var stderrTask = proc.StandardError.ReadToEndAsync(ct);

        var rawPeaks = new List<float>((int)(meta.Duration * peaksPerSecond) + 32);
        var buffer = new byte[samplesPerBucket * sizeof(float)];
        var stdout = proc.StandardOutput.BaseStream;

        double globalMax = 1e-6;
        double sumSquares = 0;
        long totalSamples = 0;

        while (true)
        {
            var bytesRead = 0;
            while (bytesRead < buffer.Length)
            {
                var n = await stdout.ReadAsync(buffer.AsMemory(bytesRead, buffer.Length - bytesRead), ct);
                if (n == 0) break;
                bytesRead += n;
            }

            if (bytesRead < sizeof(float))
                break;

            var count = bytesRead / sizeof(float);
            float bucketPeak = 0f;
            for (var i = 0; i < count; i++)
            {
                var sample = BitConverter.ToSingle(buffer, i * sizeof(float));
                var abs = MathF.Abs(sample);
                if (abs > bucketPeak) bucketPeak = abs;
                sumSquares += sample * (double)sample;
                totalSamples++;
            }

            if (bucketPeak > globalMax) globalMax = bucketPeak;
            rawPeaks.Add(bucketPeak);

            if (bytesRead < buffer.Length)
                break;
        }

        await proc.WaitForExitAsync(ct);
        var stderr = await stderrTask;
        if (proc.ExitCode != 0 && rawPeaks.Count == 0)
            throw new InvalidOperationException($"Waveform extraction failed: {stderr}");

        var normalized = new float[rawPeaks.Count];
        for (var i = 0; i < rawPeaks.Count; i++)
        {
            var linear = rawPeaks[i] / globalMax;
            // Gentle perceptual curve so quiet speech stands out cleanly against room noise
            var shaped = Math.Pow(Math.Clamp(linear, 0.0, 1.0), 0.72);
            normalized[i] = (float)Math.Round(shaped, 3);
        }

        var rms = totalSamples > 0 ? Math.Sqrt(sumSquares / totalSamples) : 1e-6;
        var maxPeakDb = Math.Round(20.0 * Math.Log10(Math.Max(globalMax, 1e-6)), 1);
        var meanVolumeDb = Math.Round(20.0 * Math.Log10(Math.Max(rms, 1e-6)), 1);

        var doc = new WaveformDocument(
            Duration: meta.Duration,
            SamplesPerSecond: peaksPerSecond,
            MaxPeakDb: maxPeakDb,
            MeanVolumeDb: meanVolumeDb,
            Peaks: normalized);

        var tmp = waveformPath + ".tmp";
        await File.WriteAllTextAsync(tmp, JsonSerializer.Serialize(doc, MediaWorkspace.JsonOptions), ct);
        File.Move(tmp, waveformPath, overwrite: true);

        onProgress?.Invoke(40, "Waveform ready", $"Generated {normalized.Length} peaks (peak {maxPeakDb} dB, mean {meanVolumeDb} dB)");
        return doc;
    }

    public async Task<FilmstripManifest> GetOrGenerateFilmstripAsync(
        ResolvedVideo video,
        VideoMetadata meta,
        Action<double, string, string?>? onProgress = null,
        CancellationToken ct = default)
    {
        var manifestPath = _workspace.GetFilmstripManifestPath(video.Id);
        if (File.Exists(manifestPath))
        {
            await using var fs = File.OpenRead(manifestPath);
            var existing = await JsonSerializer.DeserializeAsync<FilmstripManifest>(fs, MediaWorkspace.JsonOptions, ct);
            if (existing is not null && existing.Count > 0)
                return existing;
        }

        var dir = _workspace.GetFilmstripDir(video.Id);
        foreach (var old in Directory.EnumerateFiles(dir, "thumb_*.jpg"))
            File.Delete(old);

        var interval = Math.Clamp(Math.Round(meta.Duration / 180.0), 2.0, 10.0);
        const int thumbW = 160;
        const int thumbH = 90;

        onProgress?.Invoke(45, "Generating filmstrip thumbnails", $"Sampling 1 frame every {interval:0.#}s...");

        var psi = new ProcessStartInfo("ffmpeg")
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        psi.ArgumentList.Add("-y");
        psi.ArgumentList.Add("-hide_banner");
        psi.ArgumentList.Add("-loglevel");
        psi.ArgumentList.Add("error");
        psi.ArgumentList.Add("-skip_frame");
        psi.ArgumentList.Add("nokey");
        psi.ArgumentList.Add("-i");
        psi.ArgumentList.Add(video.FullDiskPath);
        psi.ArgumentList.Add("-vf");
        psi.ArgumentList.Add($"fps=1/{interval.ToString("0.###", CultureInfo.InvariantCulture)},scale={thumbW}:{thumbH}:force_original_aspect_ratio=decrease,pad={thumbW}:{thumbH}:(ow-iw)/2:(oh-ih)/2:black");
        psi.ArgumentList.Add("-q:v");
        psi.ArgumentList.Add("6");
        psi.ArgumentList.Add(Path.Combine(dir, "thumb_%04d.jpg"));

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start ffmpeg for filmstrip.");
        var stderrTask = proc.StandardError.ReadToEndAsync(ct);
        await proc.WaitForExitAsync(ct);
        var stderr = await stderrTask;

        if (proc.ExitCode != 0)
        {
            _logger.LogWarning("Keyframe filmstrip decode failed ({Err}), retrying full decode.", stderr);
            psi.ArgumentList.Remove("-skip_frame");
            psi.ArgumentList.Remove("nokey");
            using var fallback = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start ffmpeg.");
            var err2 = await fallback.StandardError.ReadToEndAsync(ct);
            await fallback.WaitForExitAsync(ct);
            if (fallback.ExitCode != 0)
                throw new InvalidOperationException($"Filmstrip extraction failed: {err2}");
        }

        var files = Directory.EnumerateFiles(dir, "thumb_*.jpg")
            .OrderBy(p => p, StringComparer.Ordinal)
            .ToList();

        var frames = new List<FilmstripFrame>(files.Count);
        for (var i = 0; i < files.Count; i++)
        {
            var idx = i + 1;
            var time = Math.Round((i + 0.5) * interval, 2);
            frames.Add(new FilmstripFrame(
                Index: idx,
                Time: Math.Min(time, meta.Duration),
                Url: $"/api/videos/{video.Id}/filmstrip/{idx}"));
        }

        var manifest = new FilmstripManifest(
            Duration: meta.Duration,
            IntervalSeconds: interval,
            ThumbWidth: thumbW,
            ThumbHeight: thumbH,
            Count: frames.Count,
            Frames: frames);

        var tmp = manifestPath + ".tmp";
        await File.WriteAllTextAsync(tmp, JsonSerializer.Serialize(manifest, MediaWorkspace.JsonOptions), ct);
        File.Move(tmp, manifestPath, overwrite: true);

        onProgress?.Invoke(98, "Filmstrip ready", $"Generated {frames.Count} thumbnails");
        return manifest;
    }

    public async Task<(string WavPath, double MaxVolumeDb)> ExtractWhisperWavAsync(
        ResolvedVideo video,
        Action<double, string, string?>? onProgress = null,
        CancellationToken ct = default)
    {
        var workDir = _workspace.GetVideoWorkDir(video.Id);
        var rawWav = Path.Combine(workDir, "audio-16k.wav");
        var normWav = Path.Combine(workDir, "audio-16k-norm.wav");

        onProgress?.Invoke(5, "Extracting 16 kHz audio", "Running ffmpeg audio extraction...");

        if (!File.Exists(rawWav))
        {
            await RunFfmpegSimpleAsync(
            [
                "-y", "-hide_banner", "-loglevel", "error",
                "-i", video.FullDiskPath,
                "-vn", "-acodec", "pcm_s16le", "-ar", "16000", "-ac", "1",
                rawWav
            ], ct);
        }

        // Probe max volume so very quiet recordings get clean lossless gain before whisper-cli
        var psi = new ProcessStartInfo("ffmpeg")
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        psi.ArgumentList.Add("-hide_banner");
        psi.ArgumentList.Add("-i");
        psi.ArgumentList.Add(rawWav);
        psi.ArgumentList.Add("-af");
        psi.ArgumentList.Add("volumedetect");
        psi.ArgumentList.Add("-f");
        psi.ArgumentList.Add("null");
        psi.ArgumentList.Add("-");

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start ffmpeg volumedetect.");
        var stderr = await proc.StandardError.ReadToEndAsync(ct);
        await proc.WaitForExitAsync(ct);

        var maxVol = -3.0;
        var match = MaxVolumeRegex().Match(stderr);
        if (match.Success && double.TryParse(match.Groups[1].Value, CultureInfo.InvariantCulture, out var parsed))
        {
            maxVol = parsed;
        }

        if (maxVol < -12.0)
        {
            var gainDb = Math.Clamp(-4.0 - maxVol, 0.0, 20.0);
            onProgress?.Invoke(12, "Boosting quiet audio for Whisper", $"Peak is {maxVol:0.0} dB; applying +{gainDb:0.0} dB for transcription...");
            await RunFfmpegSimpleAsync(
            [
                "-y", "-hide_banner", "-loglevel", "error",
                "-i", rawWav,
                "-af", $"volume={gainDb.ToString("0.0", CultureInfo.InvariantCulture)}dB",
                normWav
            ], ct);
            return (normWav, maxVol);
        }

        return (rawWav, maxVol);
    }

    public async Task<(string OutputFileName, string OutputPath)> ExportVideoAsync(
        ResolvedVideo video,
        VideoMetadata meta,
        ProjectCuts project,
        ExportRequest? request,
        Action<double, string, string?> onProgress,
        CancellationToken ct = default)
    {
        var settings = request?.SettingsOverride ?? project.Settings;
        var kept = MediaWorkspace.ComputeKeptSegments(meta.Duration, project.Cuts);
        if (kept.Count == 0)
            throw new InvalidOperationException("Nothing to export — all segments are currently cut out.");

        var totalEditedDuration = kept.Sum(s => s.Duration);
        var hasAudio = !string.Equals(meta.AudioCodec, "none", StringComparison.OrdinalIgnoreCase);

        var defaultStem = Path.GetFileNameWithoutExtension(video.FileName);
        var rawFileName = string.IsNullOrWhiteSpace(request?.OutputFileName)
            ? $"{defaultStem}-cut.mp4"
            : Path.GetFileName(request!.OutputFileName!.Trim());
        if (!rawFileName.EndsWith(".mp4", StringComparison.OrdinalIgnoreCase))
            rawFileName += ".mp4";

        Directory.CreateDirectory(_workspace.ExportsDirectory);
        var finalPath = Path.Combine(_workspace.ExportsDirectory, rawFileName);
        var tempPath = Path.Combine(_workspace.ExportsDirectory, $"{Path.GetFileNameWithoutExtension(rawFileName)}.part.mp4");

        // Build frame-accurate filter_complex using multi-input fast seeking
        var inv = CultureInfo.InvariantCulture;
        var filter = new StringBuilder();
        var fadeIn = Math.Clamp(settings.FadeInSeconds, 0, totalEditedDuration / 2.0);
        var fadeOut = Math.Clamp(settings.FadeOutSeconds, 0, totalEditedDuration / 2.0);
        var microFadeSec = Math.Clamp(settings.CutAudioFadeMs / 1000.0, 0, 0.2);

        for (var i = 0; i < kept.Count; i++)
        {
            var seg = kept[i];
            var durStr = seg.Duration.ToString("0.######", inv);
            filter.AppendLine($"[{i}:v]trim=start=0:duration={durStr},setpts=PTS-STARTPTS[v{i}];");

            if (hasAudio)
            {
                var aChain = new List<string>
                {
                    $"atrim=start=0:duration={durStr}",
                    "asetpts=PTS-STARTPTS"
                };

                if (microFadeSec > 0.001 && kept.Count > 1)
                {
                    var clampedMicro = Math.Min(microFadeSec, seg.Duration / 3.0);
                    var microStr = clampedMicro.ToString("0.####", inv);
                    if (i > 0)
                    {
                        aChain.Add($"afade=t=in:st=0:d={microStr}");
                    }
                    if (i < kept.Count - 1)
                    {
                        var outStart = Math.Max(0, seg.Duration - clampedMicro);
                        aChain.Add($"afade=t=out:st={outStart.ToString("0.######", inv)}:d={microStr}");
                    }
                }

                filter.AppendLine($"[{i}:a]{string.Join(",", aChain)}[a{i}];");
            }
        }

        string vcLabel, acLabel;
        if (kept.Count > 1)
        {
            for (var i = 0; i < kept.Count; i++)
            {
                filter.Append($"[v{i}]");
                if (hasAudio) filter.Append($"[a{i}]");
            }
            filter.AppendLine(hasAudio
                ? $"concat=n={kept.Count}:v=1:a=1[vc][ac];"
                : $"concat=n={kept.Count}:v=1:a=0[vc];");
            vcLabel = "vc";
            acLabel = "ac";
        }
        else
        {
            vcLabel = "v0";
            acLabel = "a0";
        }

        // Video fade-in from black & fade-out to black
        var vFinalChain = new List<string>();
        if (fadeIn > 0.01)
            vFinalChain.Add($"fade=t=in:st=0:d={fadeIn.ToString("0.###", inv)}:color=black");
        if (fadeOut > 0.01)
        {
            var fadeOutStart = Math.Max(0, totalEditedDuration - fadeOut);
            vFinalChain.Add($"fade=t=out:st={fadeOutStart.ToString("0.######", inv)}:d={fadeOut.ToString("0.###", inv)}:color=black");
        }
        if (vFinalChain.Count == 0)
            vFinalChain.Add("null");

        filter.AppendLine($"[{vcLabel}]{string.Join(",", vFinalChain)}[vout]" + (hasAudio ? ";" : ""));

        if (hasAudio)
        {
            var aFinalChain = new List<string>();
            if (settings.NormalizeAudio)
            {
                aFinalChain.Add("loudnorm=I=-16:TP=-1.5:LRA=11");
                // loudnorm internally upsamples to 192 kHz and can emit non-monotonic PTS after concat;
                // resample back to source rate and regenerate clean sample-based PTS before fades/AAC.
                aFinalChain.Add($"aresample={meta.SampleRate.ToString(inv)}");
                aFinalChain.Add("asetpts=N/SR/TB");
            }

            if (settings.FadeAudio)
            {
                if (fadeIn > 0.01)
                    aFinalChain.Add($"afade=t=in:st=0:d={fadeIn.ToString("0.###", inv)}");
                if (fadeOut > 0.01)
                {
                    var fadeOutStart = Math.Max(0, totalEditedDuration - fadeOut);
                    aFinalChain.Add($"afade=t=out:st={fadeOutStart.ToString("0.######", inv)}:d={fadeOut.ToString("0.###", inv)}");
                }
            }

            if (aFinalChain.Count == 0)
                aFinalChain.Add("anull");

            filter.AppendLine($"[{acLabel}]{string.Join(",", aFinalChain)}[aout]");
        }

        var filterGraph = filter.ToString().Trim();
        var filterScriptPath = Path.Combine(_workspace.GetVideoWorkDir(video.Id), "last-export-filter.txt");
        await File.WriteAllTextAsync(filterScriptPath, filterGraph, ct);

        var psi = new ProcessStartInfo("ffmpeg")
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        psi.ArgumentList.Add("-y");
        psi.ArgumentList.Add("-hide_banner");
        psi.ArgumentList.Add("-loglevel");
        psi.ArgumentList.Add("warning");
        psi.ArgumentList.Add("-progress");
        psi.ArgumentList.Add("pipe:1");
        psi.ArgumentList.Add("-nostats");

        foreach (var seg in kept)
        {
            psi.ArgumentList.Add("-ss");
            psi.ArgumentList.Add(seg.Start.ToString("0.######", inv));
            psi.ArgumentList.Add("-t");
            psi.ArgumentList.Add((seg.Duration + 1.0).ToString("0.######", inv));
            psi.ArgumentList.Add("-i");
            psi.ArgumentList.Add(video.FullDiskPath);
        }

        psi.ArgumentList.Add("-filter_complex");
        psi.ArgumentList.Add(filterGraph);
        psi.ArgumentList.Add("-map");
        psi.ArgumentList.Add("[vout]");
        if (hasAudio)
        {
            psi.ArgumentList.Add("-map");
            psi.ArgumentList.Add("[aout]");
        }

        var crf = Math.Clamp(settings.Crf <= 0 ? 23 : settings.Crf, 16, 32);
        var useVideoToolbox = string.Equals(settings.Encoder, "h264_videotoolbox", StringComparison.OrdinalIgnoreCase);
        if (useVideoToolbox)
        {
            // Constant-quality VBR instead of fixed bitrate so static slides stay compact
            var vtQuality = Math.Clamp((int)Math.Round(116.0 - crf * 2.8), 35, 75);
            psi.ArgumentList.Add("-c:v");
            psi.ArgumentList.Add("h264_videotoolbox");
            psi.ArgumentList.Add("-q:v");
            psi.ArgumentList.Add(vtQuality.ToString(inv));
            psi.ArgumentList.Add("-allow_sw");
            psi.ArgumentList.Add("1");
            psi.ArgumentList.Add("-profile:v");
            psi.ArgumentList.Add("high");
        }
        else
        {
            psi.ArgumentList.Add("-c:v");
            psi.ArgumentList.Add("libx264");
            psi.ArgumentList.Add("-crf");
            psi.ArgumentList.Add(crf.ToString(inv));
            psi.ArgumentList.Add("-preset");
            psi.ArgumentList.Add("medium");
        }

        psi.ArgumentList.Add("-pix_fmt");
        psi.ArgumentList.Add("yuv420p");
        psi.ArgumentList.Add("-r");
        psi.ArgumentList.Add(meta.Fps.ToString("0.###", inv));

        if (meta.ColorSpace.Contains("bt709", StringComparison.OrdinalIgnoreCase))
        {
            psi.ArgumentList.Add("-color_primaries");
            psi.ArgumentList.Add("bt709");
            psi.ArgumentList.Add("-color_trc");
            psi.ArgumentList.Add("bt709");
            psi.ArgumentList.Add("-colorspace");
            psi.ArgumentList.Add("bt709");
        }

        if (hasAudio)
        {
            // Avoid inflating audio bitrate above the source stream (e.g. keep 128k for 128k source)
            var targetAudioKbps = meta.AudioBitrate > 0
                ? Math.Clamp((int)Math.Round(meta.AudioBitrate / 1000.0), 96, 192)
                : 128;

            psi.ArgumentList.Add("-c:a");
            psi.ArgumentList.Add("aac");
            psi.ArgumentList.Add("-b:a");
            psi.ArgumentList.Add($"{targetAudioKbps}k");
            psi.ArgumentList.Add("-ar");
            psi.ArgumentList.Add(meta.SampleRate.ToString(inv));
            psi.ArgumentList.Add("-ac");
            psi.ArgumentList.Add(meta.Channels.ToString(inv));
        }

        psi.ArgumentList.Add("-movflags");
        psi.ArgumentList.Add("+faststart");
        psi.ArgumentList.Add(tempPath);

        onProgress(1, $"Encoding {kept.Count} segments ({FormatDuration(totalEditedDuration)})", $"Starting ffmpeg ({settings.Encoder}) -> {rawFileName}");

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start ffmpeg export.");

        var stderrLines = new List<string>();
        var stderrTask = Task.Run(async () =>
        {
            while (await proc.StandardError.ReadLineAsync(ct) is { } line)
            {
                stderrLines.Add(line);
                if (!string.IsNullOrWhiteSpace(line))
                    onProgress(-1, "Encoding video", line);
            }
        }, ct);

        double lastPercent = 1;
        while (await proc.StandardOutput.ReadLineAsync(ct) is { } line)
        {
            if (line.StartsWith("out_time_us=", StringComparison.Ordinal) &&
                long.TryParse(line["out_time_us=".Length..], out var us) &&
                totalEditedDuration > 0)
            {
                var outSec = us / 1_000_000.0;
                var pct = Math.Clamp(outSec / totalEditedDuration * 99.0, 1.0, 99.0);
                if (pct - lastPercent >= 0.5)
                {
                    lastPercent = pct;
                    onProgress(pct, $"Encoding ({FormatDuration(outSec)} / {FormatDuration(totalEditedDuration)})", null);
                }
            }
            else if (line == "progress=end")
            {
                onProgress(99.5, "Finalizing MP4 (faststart)", null);
            }
        }

        await stderrTask;
        await proc.WaitForExitAsync(ct);

        if (proc.ExitCode != 0)
        {
            if (File.Exists(tempPath)) File.Delete(tempPath);
            var errSummary = string.Join(" | ", stderrLines.TakeLast(6));
            throw new InvalidOperationException($"ffmpeg export failed (exit {proc.ExitCode}): {errSummary}");
        }

        File.Move(tempPath, finalPath, overwrite: true);
        onProgress(100, "Export complete", $"Saved {finalPath}");
        return (rawFileName, finalPath);
    }

    private static async Task RunFfmpegSimpleAsync(string[] args, CancellationToken ct)
    {
        var psi = new ProcessStartInfo("ffmpeg")
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        foreach (var a in args) psi.ArgumentList.Add(a);

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start ffmpeg.");
        var stderr = await proc.StandardError.ReadToEndAsync(ct);
        await proc.WaitForExitAsync(ct);
        if (proc.ExitCode != 0)
            throw new InvalidOperationException($"ffmpeg failed: {stderr}");
    }

    private static double ParseDouble(JsonElement el, string prop)
    {
        if (!el.TryGetProperty(prop, out var val)) return 0;
        if (val.ValueKind == JsonValueKind.Number) return val.GetDouble();
        if (val.ValueKind == JsonValueKind.String &&
            double.TryParse(val.GetString(), CultureInfo.InvariantCulture, out var d))
            return d;
        return 0;
    }

    private static long ParseLong(JsonElement el, string prop)
    {
        if (!el.TryGetProperty(prop, out var val)) return 0;
        if (val.ValueKind == JsonValueKind.Number) return val.GetInt64();
        if (val.ValueKind == JsonValueKind.String &&
            long.TryParse(val.GetString(), CultureInfo.InvariantCulture, out var l))
            return l;
        return 0;
    }

    private static double ParseFraction(JsonElement el, string prop)
    {
        if (!el.TryGetProperty(prop, out var val)) return 0;
        var s = val.GetString();
        if (string.IsNullOrWhiteSpace(s)) return 0;
        var parts = s.Split('/');
        if (parts.Length == 2 &&
            double.TryParse(parts[0], CultureInfo.InvariantCulture, out var num) &&
            double.TryParse(parts[1], CultureInfo.InvariantCulture, out var den) &&
            den > 0)
        {
            return num / den;
        }
        return double.TryParse(s, CultureInfo.InvariantCulture, out var plain) ? plain : 0;
    }

    private static string FormatDuration(double seconds)
    {
        var ts = TimeSpan.FromSeconds(Math.Max(0, seconds));
        return ts.TotalHours >= 1
            ? $"{(int)ts.TotalHours}:{ts.Minutes:D2}:{ts.Seconds:D2}"
            : $"{ts.Minutes:D2}:{ts.Seconds:D2}";
    }

    [GeneratedRegex(@"max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB", RegexOptions.IgnoreCase)]
    private static partial Regex MaxVolumeRegex();
}
