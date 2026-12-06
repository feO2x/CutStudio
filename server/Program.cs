using System.Text.Json;
using VideoCutter.Server.Models;
using VideoCutter.Server.Services;

var builder = WebApplication.CreateBuilder(args);

builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
    options.SerializerOptions.PropertyNameCaseInsensitive = true;
});

builder.Services.AddCors(options =>
{
    options.AddDefaultPolicy(policy =>
    {
        policy.WithOrigins("http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:5080")
            .AllowAnyHeader()
            .AllowAnyMethod();
    });
});

builder.Services.AddSingleton<MediaWorkspace>();
builder.Services.AddSingleton<JobManager>();
builder.Services.AddSingleton<FfmpegService>();
builder.Services.AddSingleton<WhisperService>();

var app = builder.Build();

app.UseCors();
app.UseDefaultFiles();
app.UseStaticFiles();

var api = app.MapGroup("/api");

api.MapGet("/health", async (MediaWorkspace workspace, CancellationToken ct) =>
{
    var ffmpegTask = FfmpegService.IsToolAvailableAsync("ffmpeg", ct);
    var ffprobeTask = FfmpegService.IsToolAvailableAsync("ffprobe", ct);
    var whisperTask = FfmpegService.IsToolAvailableAsync("whisper-cli", ct);
    await Task.WhenAll(ffmpegTask, ffprobeTask, whisperTask);

    return Results.Ok(new HealthResponse(
        Ok: ffmpegTask.Result && ffprobeTask.Result,
        FfmpegAvailable: ffmpegTask.Result,
        FfprobeAvailable: ffprobeTask.Result,
        WhisperAvailable: whisperTask.Result,
        WhisperModelPath: workspace.FindWhisperModelPath(),
        VideoDirectory: workspace.VideoDirectory,
        ExportsDirectory: workspace.ExportsDirectory,
        WorkDirectory: workspace.WorkDirectory));
});

api.MapGet("/videos", async (MediaWorkspace workspace, FfmpegService ffmpeg, CancellationToken ct) =>
{
    var videos = workspace.DiscoverVideos();
    var summaries = new List<VideoSummary>(videos.Count);

    foreach (var v in videos)
    {
        VideoMetadata? meta = null;
        try
        {
            meta = await ffmpeg.GetOrProbeMetadataAsync(v, ct);
        }
        catch
        {
            // Keep video discoverable even if probe fails
        }

        var cutsDoc = await workspace.ReadCutsAsync(v, ct);
        var duration = meta?.Duration ?? 0;
        var kept = MediaWorkspace.ComputeKeptSegments(duration, cutsDoc.Cuts);
        var editedDur = Math.Round(kept.Sum(s => s.Duration), 2);

        summaries.Add(new VideoSummary(
            Id: v.Id,
            FileName: v.FileName,
            SizeBytes: v.SizeBytes,
            LastModifiedUtc: v.LastModifiedUtc,
            Metadata: meta,
            HasTranscript: File.Exists(workspace.GetTranscriptPath(v.Id)) || File.Exists(workspace.GetWhisperRawJsonPath(v.Id)),
            HasWaveform: File.Exists(workspace.GetWaveformPath(v.Id)),
            HasFilmstrip: File.Exists(workspace.GetFilmstripManifestPath(v.Id)),
            HasCuts: File.Exists(workspace.GetCutsPath(v.Id)),
            EnabledCutCount: cutsDoc.Cuts.Count(c => c.Enabled),
            TotalCutCount: cutsDoc.Cuts.Count,
            EstimatedEditedDuration: editedDur,
            Exports: workspace.ListExportsForVideo(v)));
    }

    return Results.Ok(summaries);
});

api.MapGet("/videos/{id}", async (string id, MediaWorkspace workspace, FfmpegService ffmpeg, JobManager jobs, CancellationToken ct) =>
{
    var video = workspace.FindVideo(id);
    if (video is null) return Results.NotFound(new { error = $"Video '{id}' not found." });

    var meta = await ffmpeg.GetOrProbeMetadataAsync(video, ct);
    var cuts = await workspace.ReadCutsAsync(video, ct);
    var kept = MediaWorkspace.ComputeKeptSegments(meta.Duration, cuts.Cuts);

    var summary = new VideoSummary(
        Id: video.Id,
        FileName: video.FileName,
        SizeBytes: video.SizeBytes,
        LastModifiedUtc: video.LastModifiedUtc,
        Metadata: meta,
        HasTranscript: File.Exists(workspace.GetTranscriptPath(video.Id)) || File.Exists(workspace.GetWhisperRawJsonPath(video.Id)),
        HasWaveform: File.Exists(workspace.GetWaveformPath(video.Id)),
        HasFilmstrip: File.Exists(workspace.GetFilmstripManifestPath(video.Id)),
        HasCuts: File.Exists(workspace.GetCutsPath(video.Id)),
        EnabledCutCount: cuts.Cuts.Count(c => c.Enabled),
        TotalCutCount: cuts.Cuts.Count,
        EstimatedEditedDuration: Math.Round(kept.Sum(s => s.Duration), 2),
        Exports: workspace.ListExportsForVideo(video));

    return Results.Ok(new
    {
        video = summary,
        cuts,
        jobs = jobs.GetJobsForVideo(video.Id)
    });
});

api.MapMethods("/videos/{id}/stream", ["GET", "HEAD"], (string id, MediaWorkspace workspace) =>
{
    var video = workspace.FindVideo(id);
    if (video is null) return Results.NotFound();

    return Results.File(
        video.FullDiskPath,
        contentType: MediaWorkspace.GetContentType(video.FullDiskPath),
        enableRangeProcessing: true);
});

api.MapGet("/videos/{id}/cuts", async (string id, MediaWorkspace workspace, CancellationToken ct) =>
{
    var video = workspace.FindVideo(id);
    if (video is null) return Results.NotFound();
    return Results.Ok(await workspace.ReadCutsAsync(video, ct));
});

api.MapPut("/videos/{id}/cuts", async (string id, ProjectCuts payload, MediaWorkspace workspace, CancellationToken ct) =>
{
    var video = workspace.FindVideo(id);
    if (video is null) return Results.NotFound();
    var saved = await workspace.SaveCutsAsync(video, payload, ct);
    return Results.Ok(saved);
});

api.MapGet("/videos/{id}/transcript", async (string id, MediaWorkspace workspace, WhisperService whisper, CancellationToken ct) =>
{
    var video = workspace.FindVideo(id);
    if (video is null) return Results.NotFound();

    var doc = await whisper.GetTranscriptAsync(video.Id, ct);
    return doc is null ? Results.NotFound(new { error = "Transcript not generated yet." }) : Results.Ok(doc);
});

api.MapGet("/videos/{id}/waveform", async (string id, MediaWorkspace workspace, FfmpegService ffmpeg, CancellationToken ct) =>
{
    var video = workspace.FindVideo(id);
    if (video is null) return Results.NotFound();

    var meta = await ffmpeg.GetOrProbeMetadataAsync(video, ct);
    var waveform = await ffmpeg.GetOrGenerateWaveformAsync(video, meta, null, ct);
    return Results.Ok(waveform);
});

api.MapGet("/videos/{id}/filmstrip", async (string id, MediaWorkspace workspace, FfmpegService ffmpeg, CancellationToken ct) =>
{
    var video = workspace.FindVideo(id);
    if (video is null) return Results.NotFound();

    var meta = await ffmpeg.GetOrProbeMetadataAsync(video, ct);
    var manifest = await ffmpeg.GetOrGenerateFilmstripAsync(video, meta, null, ct);
    return Results.Ok(manifest);
});

api.MapMethods("/videos/{id}/filmstrip/{index:int}", ["GET", "HEAD"], (string id, int index, MediaWorkspace workspace, HttpContext ctx) =>
{
    var video = workspace.FindVideo(id);
    if (video is null || index < 1 || index > 9999) return Results.NotFound();

    var thumbPath = Path.Combine(workspace.GetFilmstripDir(video.Id), $"thumb_{index:D4}.jpg");
    if (!File.Exists(thumbPath)) return Results.NotFound();

    ctx.Response.Headers.CacheControl = "public, max-age=86400";
    return Results.File(thumbPath, "image/jpeg");
});

api.MapPost("/videos/{id}/prepare", (string id, MediaWorkspace workspace, FfmpegService ffmpeg, JobManager jobs) =>
{
    var video = workspace.FindVideo(id);
    if (video is null) return Results.NotFound();

    var job = jobs.StartOrAttach(video.Id, "prepare", async (progress, ct) =>
    {
        var meta = await ffmpeg.GetOrProbeMetadataAsync(video, ct);
        await ffmpeg.GetOrGenerateWaveformAsync(video, meta, progress, ct);
        await ffmpeg.GetOrGenerateFilmstripAsync(video, meta, progress, ct);
        return (null, null);
    });

    return Results.Accepted($"/api/jobs/{job.JobId}", job);
});

api.MapPost("/videos/{id}/transcribe", (string id, TranscribeRequest? req, MediaWorkspace workspace, WhisperService whisper, JobManager jobs) =>
{
    var video = workspace.FindVideo(id);
    if (video is null) return Results.NotFound();

    var job = jobs.StartOrAttach(video.Id, "transcribe", async (progress, ct) =>
    {
        await whisper.TranscribeAsync(video, req?.Language, req?.Force ?? false, progress, ct);
        return (null, null);
    });

    return Results.Accepted($"/api/jobs/{job.JobId}", job);
});

api.MapPost("/videos/{id}/export", (string id, ExportRequest? req, MediaWorkspace workspace, FfmpegService ffmpeg, JobManager jobs) =>
{
    var video = workspace.FindVideo(id);
    if (video is null) return Results.NotFound();

    var job = jobs.StartOrAttach(video.Id, "export", async (progress, ct) =>
    {
        var meta = await ffmpeg.GetOrProbeMetadataAsync(video, ct);
        var cuts = await workspace.ReadCutsAsync(video, ct);
        return await ffmpeg.ExportVideoAsync(video, meta, cuts, req, progress, ct);
    });

    return Results.Accepted($"/api/jobs/{job.JobId}", job);
});

api.MapMethods("/videos/{id}/exports/{fileName}", ["GET", "HEAD"], (string id, string fileName, bool? download, MediaWorkspace workspace) =>
{
    var video = workspace.FindVideo(id);
    if (video is null) return Results.NotFound();

    var path = workspace.ResolveExportDiskPath(fileName);
    if (path is null || !File.Exists(path)) return Results.NotFound();

    if (download == true)
    {
        return Results.File(path, MediaWorkspace.GetContentType(path), Path.GetFileName(path), enableRangeProcessing: true);
    }

    return Results.File(path, MediaWorkspace.GetContentType(path), enableRangeProcessing: true);
});

api.MapGet("/jobs/{jobId}", (string jobId, JobManager jobs) =>
{
    var job = jobs.GetJob(jobId);
    return job is null ? Results.NotFound() : Results.Ok(job);
});

api.MapGet("/jobs/{jobId}/events", async (string jobId, JobManager jobs, HttpContext ctx, CancellationToken ct) =>
{
    var reader = jobs.Subscribe(jobId);
    if (reader is null)
    {
        ctx.Response.StatusCode = StatusCodes.Status404NotFound;
        return;
    }

    ctx.Response.Headers.ContentType = "text/event-stream";
    ctx.Response.Headers.CacheControl = "no-cache";
    ctx.Response.Headers.Connection = "keep-alive";

    await foreach (var snapshot in reader.ReadAllAsync(ct))
    {
        var json = JsonSerializer.Serialize(snapshot, MediaWorkspace.CompactJsonOptions);
        await ctx.Response.WriteAsync($"data: {json}\n\n", ct);
        await ctx.Response.Body.FlushAsync(ct);
    }
});

app.Map("/api/{**rest}", () => Results.NotFound(new { error = "API endpoint not found." }));
app.MapFallbackToFile("index.html");

app.Run();
