using System.Collections.Concurrent;
using System.Threading.Channels;
using VideoCutter.Server.Models;

namespace VideoCutter.Server.Services;

public sealed class JobManager
{
    private sealed class JobEntry
    {
        public required JobSnapshot Snapshot;
        public readonly object Sync = new();
        public readonly List<Channel<JobSnapshot>> Subscribers = [];
    }

    private readonly ConcurrentDictionary<string, JobEntry> _jobs = new();

    public JobSnapshot StartOrAttach(
        string videoId,
        string kind,
        Func<Action<double, string, string?>, CancellationToken, Task<(string? OutputFileName, string? OutputPath)>> work)
    {
        foreach (var existing in _jobs.Values)
        {
            lock (existing.Sync)
            {
                if (existing.Snapshot.VideoId == videoId &&
                    existing.Snapshot.Kind == kind &&
                    existing.Snapshot.Status is "queued" or "running")
                {
                    return existing.Snapshot;
                }
            }
        }

        var jobId = $"{kind}-{Guid.NewGuid():N}"[..16];
        var initial = new JobSnapshot(
            JobId: jobId,
            VideoId: videoId,
            Kind: kind,
            Status: "running",
            Percent: 0,
            Stage: "Starting",
            Message: null,
            Error: null,
            OutputFileName: null,
            OutputPath: null,
            StartedAtUtc: DateTime.UtcNow,
            CompletedAtUtc: null,
            LogTail: []);

        var entry = new JobEntry { Snapshot = initial };
        _jobs[jobId] = entry;

        _ = Task.Run(async () =>
        {
            try
            {
                var (outputFileName, outputPath) = await work((percent, stage, logLine) =>
                {
                    Update(entry, snap =>
                    {
                        var logs = snap.LogTail;
                        if (!string.IsNullOrWhiteSpace(logLine))
                        {
                            logs = [.. logs.TakeLast(39), logLine.Trim()];
                        }
                        return snap with
                        {
                            Percent = percent >= 0 ? Math.Clamp(Math.Round(percent, 1), 0, 100) : snap.Percent,
                            Stage = !string.IsNullOrWhiteSpace(stage) ? stage : snap.Stage,
                            LogTail = logs
                        };
                    });
                }, CancellationToken.None);

                Update(entry, snap => snap with
                {
                    Status = "completed",
                    Percent = 100,
                    Stage = "Done",
                    Message = outputFileName is not null ? $"Saved {outputFileName}" : "Completed",
                    OutputFileName = outputFileName,
                    OutputPath = outputPath,
                    CompletedAtUtc = DateTime.UtcNow
                }, completeChannels: true);
            }
            catch (Exception ex)
            {
                Update(entry, snap => snap with
                {
                    Status = "failed",
                    Stage = "Failed",
                    Error = ex.Message,
                    CompletedAtUtc = DateTime.UtcNow
                }, completeChannels: true);
            }
        });

        return initial;
    }

    public JobSnapshot? GetJob(string jobId)
    {
        if (!_jobs.TryGetValue(jobId, out var entry))
            return null;

        lock (entry.Sync)
        {
            return entry.Snapshot;
        }
    }

    public IReadOnlyList<JobSnapshot> GetJobsForVideo(string videoId)
    {
        var list = new List<JobSnapshot>();
        foreach (var entry in _jobs.Values)
        {
            lock (entry.Sync)
            {
                if (entry.Snapshot.VideoId == videoId)
                    list.Add(entry.Snapshot);
            }
        }
        return list.OrderByDescending(j => j.StartedAtUtc).Take(10).ToList();
    }

    public ChannelReader<JobSnapshot>? Subscribe(string jobId)
    {
        if (!_jobs.TryGetValue(jobId, out var entry))
            return null;

        var channel = Channel.CreateUnbounded<JobSnapshot>();
        lock (entry.Sync)
        {
            channel.Writer.TryWrite(entry.Snapshot);
            if (entry.Snapshot.Status is "completed" or "failed")
            {
                channel.Writer.TryComplete();
            }
            else
            {
                entry.Subscribers.Add(channel);
            }
        }

        return channel.Reader;
    }

    private static void Update(JobEntry entry, Func<JobSnapshot, JobSnapshot> mutator, bool completeChannels = false)
    {
        List<Channel<JobSnapshot>> subs;
        JobSnapshot updated;
        lock (entry.Sync)
        {
            updated = mutator(entry.Snapshot);
            entry.Snapshot = updated;
            subs = [.. entry.Subscribers];
            if (completeChannels)
                entry.Subscribers.Clear();
        }

        foreach (var ch in subs)
        {
            ch.Writer.TryWrite(updated);
            if (completeChannels)
                ch.Writer.TryComplete();
        }
    }
}
