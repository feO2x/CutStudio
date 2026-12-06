using System.Text.Json.Serialization;

namespace VideoCutter.Server.Models;

public sealed record HealthResponse(
    bool Ok,
    bool FfmpegAvailable,
    bool FfprobeAvailable,
    bool WhisperAvailable,
    string? WhisperModelPath,
    string VideoDirectory,
    string ExportsDirectory,
    string WorkDirectory);

public sealed record VideoMetadata(
    double Duration,
    int Width,
    int Height,
    double Fps,
    string VideoCodec,
    string AudioCodec,
    long Bitrate,
    long AudioBitrate,
    int SampleRate,
    int Channels,
    string ColorSpace);

public sealed record ExportedFileInfo(
    string FileName,
    long SizeBytes,
    DateTime LastModifiedUtc,
    string StreamUrl,
    string DownloadUrl);

public sealed record VideoSummary(
    string Id,
    string FileName,
    long SizeBytes,
    DateTime LastModifiedUtc,
    VideoMetadata? Metadata,
    bool HasTranscript,
    bool HasWaveform,
    bool HasFilmstrip,
    bool HasCuts,
    int EnabledCutCount,
    int TotalCutCount,
    double EstimatedEditedDuration,
    IReadOnlyList<ExportedFileInfo> Exports);

public sealed record CutItem
{
    public string Id { get; init; } = Guid.NewGuid().ToString("N")[..8];
    public double Start { get; init; }
    public double End { get; init; }
    public bool Enabled { get; init; } = true;
    public string Category { get; init; } = "custom";
    public string Label { get; init; } = "";
    public string Reason { get; init; } = "";
    public string Source { get; init; } = "user";
}

public sealed record EditSettings
{
    public double FadeInSeconds { get; init; } = 1.0;
    public double FadeOutSeconds { get; init; } = 1.5;
    public bool FadeAudio { get; init; } = true;
    public int CutAudioFadeMs { get; init; } = 25;
    public bool NormalizeAudio { get; init; } = false;
    public string Encoder { get; init; } = "libx264";
    public int Crf { get; init; } = 23;
}

public sealed record ProjectCuts
{
    public int Version { get; init; } = 1;
    public string VideoFileName { get; init; } = "";
    public DateTime UpdatedAtUtc { get; init; } = DateTime.UtcNow;
    public string Summary { get; init; } = "";
    public EditSettings Settings { get; init; } = new();
    public List<CutItem> Cuts { get; init; } = [];
}

public sealed record TranscriptWord(
    double Start,
    double End,
    string Text,
    double Probability);

public sealed record TranscriptSegment(
    int Id,
    double Start,
    double End,
    string Text,
    List<TranscriptWord> Words);

public sealed record TranscriptDocument(
    string Language,
    string Model,
    DateTime GeneratedAtUtc,
    List<TranscriptSegment> Segments);

public sealed record WaveformDocument(
    double Duration,
    double SamplesPerSecond,
    double MaxPeakDb,
    double MeanVolumeDb,
    float[] Peaks);

public sealed record FilmstripManifest(
    double Duration,
    double IntervalSeconds,
    int ThumbWidth,
    int ThumbHeight,
    int Count,
    List<FilmstripFrame> Frames);

public sealed record FilmstripFrame(
    int Index,
    double Time,
    string Url);

public sealed record TranscribeRequest(
    string? Language = null,
    bool Force = false);

public sealed record ExportRequest(
    string? OutputFileName = null,
    EditSettings? SettingsOverride = null);

public sealed record TimeRange(double Start, double End)
{
    [JsonIgnore]
    public double Duration => Math.Max(0, End - Start);
}

public sealed record JobSnapshot(
    string JobId,
    string VideoId,
    string Kind,
    string Status,
    double Percent,
    string Stage,
    string? Message,
    string? Error,
    string? OutputFileName,
    string? OutputPath,
    DateTime StartedAtUtc,
    DateTime? CompletedAtUtc,
    List<string> LogTail);
