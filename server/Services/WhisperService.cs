using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using VideoCutter.Server.Models;

namespace VideoCutter.Server.Services;

public sealed partial class WhisperService
{
    private readonly MediaWorkspace _workspace;
    private readonly FfmpegService _ffmpeg;

    public WhisperService(MediaWorkspace workspace, FfmpegService ffmpeg)
    {
        _workspace = workspace;
        _ffmpeg = ffmpeg;
    }

    public async Task<TranscriptDocument?> GetTranscriptAsync(string videoId, CancellationToken ct = default)
    {
        var path = _workspace.GetTranscriptPath(videoId);
        if (File.Exists(path))
        {
            await using var fs = File.OpenRead(path);
            return await JsonSerializer.DeserializeAsync<TranscriptDocument>(fs, MediaWorkspace.JsonOptions, ct);
        }

        // Auto-convert whisper-raw.json if present (e.g., generated externally via CLI)
        var rawPath = _workspace.GetWhisperRawJsonPath(videoId);
        if (File.Exists(rawPath))
        {
            var converted = await ConvertWhisperRawJsonAsync(rawPath, path, ct);
            return converted;
        }

        return null;
    }

    public async Task<TranscriptDocument> TranscribeAsync(
        ResolvedVideo video,
        string? language,
        bool force,
        Action<double, string, string?> onProgress,
        CancellationToken ct = default)
    {
        var transcriptPath = _workspace.GetTranscriptPath(video.Id);
        if (!force && File.Exists(transcriptPath))
        {
            var existing = await GetTranscriptAsync(video.Id, ct);
            if (existing is not null)
            {
                onProgress(100, "Transcript loaded from cache", null);
                return existing;
            }
        }

        var modelPath = _workspace.FindWhisperModelPath()
            ?? throw new InvalidOperationException(
                "No whisper-cpp GGML model (.bin) found. Place a model in models/ or ~/.cache/whisper-cpp/.");

        var lang = string.IsNullOrWhiteSpace(language) ? _workspace.DefaultWhisperLanguage : language.Trim();
        var (wavPath, _) = await _ffmpeg.ExtractWhisperWavAsync(video, onProgress, ct);

        var workDir = _workspace.GetVideoWorkDir(video.Id);
        var outPrefix = Path.Combine(workDir, "whisper-raw");

        onProgress(18, $"Transcribing with whisper-cli ({lang})", $"Model: {Path.GetFileName(modelPath)}");

        var psi = new ProcessStartInfo("whisper-cli")
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        psi.ArgumentList.Add("-m");
        psi.ArgumentList.Add(modelPath);
        psi.ArgumentList.Add("-f");
        psi.ArgumentList.Add(wavPath);
        psi.ArgumentList.Add("-l");
        psi.ArgumentList.Add(lang);
        psi.ArgumentList.Add("-ojf");
        psi.ArgumentList.Add("-osrt");
        psi.ArgumentList.Add("-pp");
        psi.ArgumentList.Add("-of");
        psi.ArgumentList.Add(outPrefix);

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start whisper-cli.");

        var stderrTail = new List<string>();
        var stdoutTask = Task.Run(async () =>
        {
            while (await proc.StandardOutput.ReadLineAsync(ct) is { } line)
            {
                if (!string.IsNullOrWhiteSpace(line))
                    onProgress(-1, $"Transcribing ({lang})", line);
            }
        }, ct);

        var stderrTask = Task.Run(async () =>
        {
            while (await proc.StandardError.ReadLineAsync(ct) is { } line)
            {
                stderrTail.Add(line);
                var m = ProgressRegex().Match(line);
                if (m.Success && int.TryParse(m.Groups[1].Value, out var pct))
                {
                    var mapped = 18.0 + pct * 0.78;
                    onProgress(mapped, $"Transcribing ({pct}%)", null);
                }
            }
        }, ct);

        await Task.WhenAll(stdoutTask, stderrTask);
        await proc.WaitForExitAsync(ct);

        if (proc.ExitCode != 0)
        {
            throw new InvalidOperationException($"whisper-cli failed: {string.Join(" | ", stderrTail.TakeLast(5))}");
        }

        var rawJsonPath = outPrefix + ".json";
        if (!File.Exists(rawJsonPath))
            throw new InvalidOperationException("whisper-cli did not produce whisper-raw.json.");

        onProgress(97, "Parsing transcript", "Building word-level transcript index...");
        var doc = await ConvertWhisperRawJsonAsync(rawJsonPath, transcriptPath, ct);
        onProgress(100, "Transcript ready", $"Parsed {doc.Segments.Count} segments");
        return doc;
    }

    public static async Task<TranscriptDocument> ConvertWhisperRawJsonAsync(
        string rawJsonPath,
        string outputTranscriptPath,
        CancellationToken ct = default)
    {
        await using var fs = File.OpenRead(rawJsonPath);
        using var doc = await JsonDocument.ParseAsync(fs, cancellationToken: ct);
        var root = doc.RootElement;

        var language = "de";
        if (root.TryGetProperty("result", out var resEl) && resEl.TryGetProperty("language", out var langEl))
            language = langEl.GetString() ?? language;

        var model = "whisper.cpp";
        if (root.TryGetProperty("params", out var paramsEl) && paramsEl.TryGetProperty("model", out var modEl))
            model = Path.GetFileName(modEl.GetString() ?? model);

        var segments = new List<TranscriptSegment>();
        if (root.TryGetProperty("transcription", out var transEl))
        {
            var id = 0;
            foreach (var seg in transEl.EnumerateArray())
            {
                var segStart = seg.GetProperty("offsets").GetProperty("from").GetDouble() / 1000.0;
                var segEnd = seg.GetProperty("offsets").GetProperty("to").GetDouble() / 1000.0;
                var segText = (seg.GetProperty("text").GetString() ?? "").Trim();

                if (string.IsNullOrWhiteSpace(segText))
                    continue;

                var words = ParseMergedWords(seg);
                segments.Add(new TranscriptSegment(
                    Id: id++,
                    Start: Math.Round(segStart, 3),
                    End: Math.Round(segEnd, 3),
                    Text: segText,
                    Words: words));
            }
        }

        var transcript = new TranscriptDocument(
            Language: language,
            Model: model,
            GeneratedAtUtc: DateTime.UtcNow,
            Segments: segments);

        var tmp = outputTranscriptPath + ".tmp";
        await File.WriteAllTextAsync(tmp, JsonSerializer.Serialize(transcript, MediaWorkspace.JsonOptions), ct);
        File.Move(tmp, outputTranscriptPath, overwrite: true);
        return transcript;
    }

    private static List<TranscriptWord> ParseMergedWords(JsonElement seg)
    {
        var words = new List<TranscriptWord>();
        if (!seg.TryGetProperty("tokens", out var tokensEl))
            return words;

        var currentText = new StringBuilder();
        double currentStart = 0;
        double currentEnd = 0;
        double probSum = 0;
        int probCount = 0;

        void Flush()
        {
            var text = currentText.ToString().Trim();
            if (text.Length > 0)
            {
                words.Add(new TranscriptWord(
                    Start: Math.Round(currentStart, 3),
                    End: Math.Round(Math.Max(currentStart, currentEnd), 3),
                    Text: text,
                    Probability: probCount > 0 ? Math.Round(probSum / probCount, 3) : 1.0));
            }
            currentText.Clear();
            probSum = 0;
            probCount = 0;
        }

        foreach (var tok in tokensEl.EnumerateArray())
        {
            var raw = tok.TryGetProperty("text", out var tEl) ? tEl.GetString() ?? "" : "";
            if (string.IsNullOrEmpty(raw))
                continue;

            // Skip Whisper control/special tokens like [_BEG_], [_TT_123], [_EOT_]
            if (raw.StartsWith("[_", StringComparison.Ordinal) && raw.EndsWith(']'))
                continue;

            var fromMs = tok.GetProperty("offsets").GetProperty("from").GetDouble() / 1000.0;
            var toMs = tok.GetProperty("offsets").GetProperty("to").GetDouble() / 1000.0;
            var prob = tok.TryGetProperty("p", out var pEl) ? pEl.GetDouble() : 1.0;

            var startsNewWord = raw[0] == ' ' || raw[0] == '\t' || raw[0] == '\n';
            if (startsNewWord && currentText.Length > 0)
            {
                Flush();
            }

            if (currentText.Length == 0)
            {
                currentStart = fromMs;
            }
            currentEnd = Math.Max(currentEnd, toMs);
            currentText.Append(raw);
            probSum += prob;
            probCount++;
        }

        Flush();
        return words;
    }

    [GeneratedRegex(@"progress\s*=\s*(\d+)%", RegexOptions.IgnoreCase)]
    private static partial Regex ProgressRegex();
}
