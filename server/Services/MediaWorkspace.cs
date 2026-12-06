using System.Globalization;
using System.Text;
using System.Text.Json;
using VideoCutter.Server.Models;

namespace VideoCutter.Server.Services;

public sealed record ResolvedVideo(
    string Id,
    string FileName,
    string FullDiskPath,
    long SizeBytes,
    DateTime LastModifiedUtc);

public sealed class MediaWorkspace
{
    private static readonly HashSet<string> VideoExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".mp4", ".mov", ".mkv", ".webm", ".m4v"
    };

    public static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = true,
        PropertyNameCaseInsensitive = true
    };

    public static readonly JsonSerializerOptions CompactJsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = false,
        PropertyNameCaseInsensitive = true
    };

    public string VideoDirectory { get; }
    public string WorkDirectory { get; }
    public string ExportsDirectory { get; }
    public string ModelsDirectory { get; }
    public string DefaultWhisperLanguage { get; }
    private readonly string? _configuredWhisperModelPath;

    public MediaWorkspace(IConfiguration configuration)
    {
        var configuredDir = Environment.GetEnvironmentVariable("VIDEO_CUTTER_DIR")
            ?? configuration["VideoCutter:VideoDirectory"];

        VideoDirectory = !string.IsNullOrWhiteSpace(configuredDir)
            ? Path.GetFullPath(configuredDir)
            : ResolveDefaultWorkspaceRoot();

        WorkDirectory = Path.Combine(VideoDirectory, ".work");
        ExportsDirectory = Path.Combine(VideoDirectory, "exports");
        ModelsDirectory = Path.Combine(VideoDirectory, "models");

        Directory.CreateDirectory(WorkDirectory);
        Directory.CreateDirectory(ExportsDirectory);

        _configuredWhisperModelPath = Environment.GetEnvironmentVariable("WHISPER_MODEL_PATH")
            ?? configuration["VideoCutter:WhisperModelPath"];

        DefaultWhisperLanguage = configuration["VideoCutter:DefaultWhisperLanguage"] ?? "de";
    }

    private static string ResolveDefaultWorkspaceRoot()
    {
        var current = new DirectoryInfo(Directory.GetCurrentDirectory());
        var probe = current;
        while (probe is not null)
        {
            if (Directory.Exists(Path.Combine(probe.FullName, ".git")) ||
                File.Exists(Path.Combine(probe.FullName, "VideoCutter.slnx")))
            {
                return probe.FullName;
            }
            probe = probe.Parent;
        }
        return current.FullName;
    }

    public IReadOnlyList<ResolvedVideo> DiscoverVideos()
    {
        if (!Directory.Exists(VideoDirectory))
            return [];

        var results = new List<ResolvedVideo>();
        var usedIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var path in Directory.EnumerateFiles(VideoDirectory).OrderBy(p => p, StringComparer.OrdinalIgnoreCase))
        {
            var ext = Path.GetExtension(path);
            if (!VideoExtensions.Contains(ext))
                continue;

            var fileInfo = new FileInfo(path);
            var nfcName = fileInfo.Name.Normalize(NormalizationForm.FormC);
            var baseId = ToVideoId(Path.GetFileNameWithoutExtension(nfcName));
            var id = baseId;
            var suffix = 2;
            while (!usedIds.Add(id))
            {
                id = $"{baseId}-{suffix++}";
            }

            results.Add(new ResolvedVideo(
                id,
                nfcName,
                fileInfo.FullName,
                fileInfo.Length,
                fileInfo.LastWriteTimeUtc));
        }

        return results;
    }

    public ResolvedVideo? FindVideo(string id)
    {
        return DiscoverVideos().FirstOrDefault(v => string.Equals(v.Id, id, StringComparison.OrdinalIgnoreCase));
    }

    public string GetVideoWorkDir(string videoId)
    {
        var dir = Path.Combine(WorkDirectory, videoId);
        Directory.CreateDirectory(dir);
        return dir;
    }

    public string GetCutsPath(string videoId) => Path.Combine(GetVideoWorkDir(videoId), "cuts.json");
    public string GetMetadataPath(string videoId) => Path.Combine(GetVideoWorkDir(videoId), "metadata.json");
    public string GetWaveformPath(string videoId) => Path.Combine(GetVideoWorkDir(videoId), "waveform.json");
    public string GetTranscriptPath(string videoId) => Path.Combine(GetVideoWorkDir(videoId), "transcript.json");
    public string GetWhisperRawJsonPath(string videoId) => Path.Combine(GetVideoWorkDir(videoId), "whisper-raw.json");
    public string GetFilmstripDir(string videoId)
    {
        var dir = Path.Combine(GetVideoWorkDir(videoId), "filmstrip");
        Directory.CreateDirectory(dir);
        return dir;
    }
    public string GetFilmstripManifestPath(string videoId) => Path.Combine(GetFilmstripDir(videoId), "manifest.json");

    public async Task<ProjectCuts> ReadCutsAsync(ResolvedVideo video, CancellationToken ct = default)
    {
        var path = GetCutsPath(video.Id);
        if (!File.Exists(path))
        {
            return new ProjectCuts
            {
                VideoFileName = video.FileName,
                UpdatedAtUtc = DateTime.UtcNow,
                Settings = new EditSettings(),
                Cuts = []
            };
        }

        await using var stream = File.OpenRead(path);
        var loaded = await JsonSerializer.DeserializeAsync<ProjectCuts>(stream, JsonOptions, ct);
        return loaded ?? new ProjectCuts { VideoFileName = video.FileName };
    }

    public async Task<ProjectCuts> SaveCutsAsync(ResolvedVideo video, ProjectCuts cuts, CancellationToken ct = default)
    {
        var normalizedCuts = cuts.Cuts
            .Where(c => c.End > c.Start + 0.02)
            .OrderBy(c => c.Start)
            .Select(c => c with
            {
                Id = string.IsNullOrWhiteSpace(c.Id) ? Guid.NewGuid().ToString("N")[..8] : c.Id.Trim(),
                Start = Math.Round(Math.Max(0, c.Start), 3),
                End = Math.Round(Math.Max(0, c.End), 3),
                Category = string.IsNullOrWhiteSpace(c.Category) ? "custom" : c.Category.Trim(),
                Source = string.IsNullOrWhiteSpace(c.Source) ? "user" : c.Source.Trim()
            })
            .ToList();

        var sanitizedSettings = cuts.Settings with
        {
            FadeInSeconds = Math.Clamp(Math.Round(cuts.Settings.FadeInSeconds, 2), 0, 10),
            FadeOutSeconds = Math.Clamp(Math.Round(cuts.Settings.FadeOutSeconds, 2), 0, 10),
            CutAudioFadeMs = Math.Clamp(cuts.Settings.CutAudioFadeMs, 0, 200),
            Encoder = string.IsNullOrWhiteSpace(cuts.Settings.Encoder) ? "libx264" : cuts.Settings.Encoder.Trim(),
            Crf = Math.Clamp(cuts.Settings.Crf <= 0 ? 23 : cuts.Settings.Crf, 16, 32)
        };

        var updated = cuts with
        {
            Version = 1,
            VideoFileName = video.FileName,
            UpdatedAtUtc = DateTime.UtcNow,
            Settings = sanitizedSettings,
            Cuts = normalizedCuts
        };

        var path = GetCutsPath(video.Id);
        var tmp = path + ".tmp";
        await File.WriteAllTextAsync(tmp, JsonSerializer.Serialize(updated, JsonOptions), ct);
        File.Move(tmp, path, overwrite: true);
        return updated;
    }

    public IReadOnlyList<ExportedFileInfo> ListExportsForVideo(ResolvedVideo video)
    {
        if (!Directory.Exists(ExportsDirectory))
            return [];

        var stemNfc = Path.GetFileNameWithoutExtension(video.FileName).Normalize(NormalizationForm.FormC);
        var stemSlug = video.Id;

        var list = new List<ExportedFileInfo>();
        foreach (var path in Directory.EnumerateFiles(ExportsDirectory))
        {
            var ext = Path.GetExtension(path);
            if (!VideoExtensions.Contains(ext))
                continue;

            var info = new FileInfo(path);
            var nfcName = info.Name.Normalize(NormalizationForm.FormC);
            if (nfcName.EndsWith(".part.mp4", StringComparison.OrdinalIgnoreCase))
                continue;

            var matches = nfcName.StartsWith(stemNfc, StringComparison.OrdinalIgnoreCase)
                || ToVideoId(Path.GetFileNameWithoutExtension(nfcName)).StartsWith(stemSlug, StringComparison.OrdinalIgnoreCase);

            if (!matches)
                continue;

            var encoded = Uri.EscapeDataString(nfcName);
            list.Add(new ExportedFileInfo(
                nfcName,
                info.Length,
                info.LastWriteTimeUtc,
                $"/api/videos/{video.Id}/exports/{encoded}",
                $"/api/videos/{video.Id}/exports/{encoded}?download=1"));
        }

        return list.OrderByDescending(e => e.LastModifiedUtc).ToList();
    }

    public string? ResolveExportDiskPath(string fileName)
    {
        var safeName = Path.GetFileName(fileName).Normalize(NormalizationForm.FormC);
        if (string.IsNullOrWhiteSpace(safeName) || !Directory.Exists(ExportsDirectory))
            return null;

        foreach (var path in Directory.EnumerateFiles(ExportsDirectory))
        {
            var candidate = Path.GetFileName(path).Normalize(NormalizationForm.FormC);
            if (string.Equals(candidate, safeName, StringComparison.Ordinal))
                return path;
        }
        return null;
    }

    public string? FindWhisperModelPath()
    {
        if (!string.IsNullOrWhiteSpace(_configuredWhisperModelPath) && File.Exists(_configuredWhisperModelPath))
            return Path.GetFullPath(_configuredWhisperModelPath);

        var candidateDirs = new[]
        {
            ModelsDirectory,
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".cache", "whisper-cpp"),
            "/opt/homebrew/share/whisper-cpp"
        };

        var found = new List<string>();
        foreach (var dir in candidateDirs)
        {
            if (Directory.Exists(dir))
            {
                found.AddRange(Directory.EnumerateFiles(dir, "*.bin"));
            }
        }

        if (found.Count == 0)
            return null;

        return found
            .OrderByDescending(p => Path.GetFileName(p).Contains("large-v3-turbo", StringComparison.OrdinalIgnoreCase))
            .ThenByDescending(p => Path.GetFileName(p).Contains("large", StringComparison.OrdinalIgnoreCase))
            .ThenByDescending(p => new FileInfo(p).Length)
            .First();
    }

    public static List<TimeRange> ComputeKeptSegments(double totalDuration, IEnumerable<CutItem> cuts)
    {
        if (totalDuration <= 0)
            return [];

        var active = cuts
            .Where(c => c.Enabled)
            .Select(c => new TimeRange(
                Math.Clamp(c.Start, 0, totalDuration),
                Math.Clamp(c.End, 0, totalDuration)))
            .Where(r => r.End > r.Start + 0.02)
            .OrderBy(r => r.Start)
            .ToList();

        var merged = new List<TimeRange>();
        foreach (var cut in active)
        {
            if (merged.Count == 0 || cut.Start > merged[^1].End + 0.02)
            {
                merged.Add(cut);
            }
            else
            {
                merged[^1] = new TimeRange(merged[^1].Start, Math.Max(merged[^1].End, cut.End));
            }
        }

        var kept = new List<TimeRange>();
        var cursor = 0.0;
        foreach (var cut in merged)
        {
            if (cut.Start - cursor >= 0.04)
            {
                kept.Add(new TimeRange(cursor, cut.Start));
            }
            cursor = Math.Max(cursor, cut.End);
        }

        if (totalDuration - cursor >= 0.04)
        {
            kept.Add(new TimeRange(cursor, totalDuration));
        }

        return kept;
    }

    public static string ToVideoId(string nameWithoutExtension)
    {
        var nfc = nameWithoutExtension.Normalize(NormalizationForm.FormC);
        var sb = new StringBuilder(nfc.Length + 8);
        foreach (var ch in nfc)
        {
            switch (ch)
            {
                case 'ä': case 'Ä': sb.Append("ae"); break;
                case 'ö': case 'Ö': sb.Append("oe"); break;
                case 'ü': case 'Ü': sb.Append("ue"); break;
                case 'ß': sb.Append("ss"); break;
                default: sb.Append(ch); break;
            }
        }

        var decomposed = sb.ToString().Normalize(NormalizationForm.FormD);
        var clean = new StringBuilder(decomposed.Length);
        var lastDash = false;
        foreach (var ch in decomposed)
        {
            if (CharUnicodeInfo.GetUnicodeCategory(ch) == UnicodeCategory.NonSpacingMark)
                continue;

            var lower = char.ToLowerInvariant(ch);
            if ((lower >= 'a' && lower <= 'z') || (lower >= '0' && lower <= '9'))
            {
                clean.Append(lower);
                lastDash = false;
            }
            else if (!lastDash && clean.Length > 0)
            {
                clean.Append('-');
                lastDash = true;
            }
        }

        var slug = clean.ToString().Trim('-');
        return string.IsNullOrEmpty(slug) ? "video" : slug;
    }

    public static string GetContentType(string path)
    {
        return Path.GetExtension(path).ToLowerInvariant() switch
        {
            ".mp4" or ".m4v" => "video/mp4",
            ".mov" => "video/quicktime",
            ".webm" => "video/webm",
            ".mkv" => "video/x-matroska",
            _ => "application/octet-stream"
        };
    }
}
