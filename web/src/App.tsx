import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Scissors } from 'lucide-react';
import { api } from './api';
import { TopBar } from './components/TopBar';
import { VideoPreview } from './components/VideoPreview';
import { CutsPanel } from './components/CutsPanel';
import { TranscriptPanel } from './components/TranscriptPanel';
import { Timeline } from './components/Timeline';
import { ExportModal } from './components/ExportModal';
import type {
  CutItem,
  EditSettings,
  ExportedFileInfo,
  FilmstripManifest,
  JobSnapshot,
  PlaybackMode,
  ProjectCuts,
  TranscriptDocument,
  TranscriptSegment,
  VideoSummary,
  WaveformDocument,
} from './types';
import {
  computeKeptSegments,
  createCutId,
  getTotalEditedDuration,
} from './utils/time';
import './styles/App.scss';

const DEFAULT_SETTINGS: EditSettings = {
  fadeInSeconds: 1.0,
  fadeOutSeconds: 1.5,
  fadeAudio: true,
  cutAudioFadeMs: 25,
  normalizeAudio: false,
  encoder: 'libx264',
  crf: 23,
};

export function App() {
  const [videos, setVideos] = useState<VideoSummary[]>([]);
  const [selectedVideoId, setSelectedVideoId] = useState<string | null>(null);
  const [activeVideo, setActiveVideo] = useState<VideoSummary | null>(null);

  const [project, setProject] = useState<ProjectCuts | null>(null);
  const [undoStack, setUndoStack] = useState<ProjectCuts[]>([]);
  const [redoStack, setRedoStack] = useState<ProjectCuts[]>([]);

  const [transcript, setTranscript] = useState<TranscriptDocument | null>(null);
  const [waveform, setWaveform] = useState<WaveformDocument | null>(null);
  const [filmstrip, setFilmstrip] = useState<FilmstripManifest | null>(null);

  const [sidebarTab, setSidebarTab] = useState<'cuts' | 'transcript'>('cuts');
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>('preview');
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [seekRequest, setSeekRequest] = useState<{
    time: number;
    autoPlay?: boolean;
    nonce: number;
  } | null>(null);

  const [selectedCutId, setSelectedCutId] = useState<string | null>(null);
  const [markIn, setMarkIn] = useState<number | null>(null);
  const [markOut, setMarkOut] = useState<number | null>(null);

  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);

  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportPreview, setExportPreview] = useState<ExportedFileInfo | null>(null);

  const [transcribeJob, setTranscribeJob] = useState<JobSnapshot | null>(null);
  const [exportJob, setExportJob] = useState<JobSnapshot | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  const saveTimerRef = useRef<number | null>(null);
  const draggingRef = useRef(false);
  const dragSnapshotRef = useRef<ProjectCuts | null>(null);
  const jobCleanupsRef = useRef<(() => void)[]>([]);

  const requestSeek = useCallback((time: number, autoPlay = false) => {
    setSeekRequest((prev) => ({
      time: Math.max(0, time),
      autoPlay,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  }, []);

  // Load list of videos in workspace
  const loadVideos = useCallback(async (keepSelected = true) => {
    try {
      const list = await api.listVideos();
      setVideos(list);
      setBootError(null);
      setSelectedVideoId((prev) => {
        if (keepSelected && prev && list.some((v) => v.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setBootError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void loadVideos(false);
  }, [loadVideos]);

  // Cleanup SSE connections on unmount
  useEffect(() => {
    return () => {
      jobCleanupsRef.current.forEach((fn) => fn());
    };
  }, []);

  // Load selected video detail + waveform + filmstrip + transcript
  useEffect(() => {
    if (!selectedVideoId) return;
    let cancelled = false;

    setExportPreview(null);
    setWaveform(null);
    setFilmstrip(null);
    setTranscript(null);
    setSelectedCutId(null);
    setUndoStack([]);
    setRedoStack([]);
    setMarkIn(null);
    setMarkOut(null);
    setSaveState('idle');

    (async () => {
      try {
        const detail = await api.getVideo(selectedVideoId);
        if (cancelled) return;

        setActiveVideo(detail.video);
        const normalizedProject: ProjectCuts = {
          ...detail.cuts,
          settings: { ...DEFAULT_SETTINGS, ...detail.cuts.settings },
        };
        setProject(normalizedProject);

        // Start playhead right at first kept moment
        const dur = detail.video.metadata?.duration ?? 0;
        const kept = computeKeptSegments(dur, normalizedProject.cuts);
        const initialStart = kept[0]?.start ?? 0;
        setCurrentTime(initialStart);
        requestSeek(initialStart, false);

        // Load waveform, filmstrip, transcript in parallel
        api
          .getWaveform(selectedVideoId)
          .then((wf) => {
            if (!cancelled) setWaveform(wf);
          })
          .catch(() => {});

        api
          .getFilmstrip(selectedVideoId)
          .then((fs) => {
            if (!cancelled) setFilmstrip(fs);
          })
          .catch(() => {});

        api
          .getTranscript(selectedVideoId)
          .then((tr) => {
            if (!cancelled) setTranscript(tr);
          })
          .catch(() => {});
      } catch (err) {
        if (!cancelled) {
          setBootError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedVideoId, requestSeek]);

  // Persist cuts to backend (debounced)
  const scheduleSave = useCallback(
    (videoId: string, nextProject: ProjectCuts) => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      setSaveState('saving');
      setSaveError(null);

      saveTimerRef.current = window.setTimeout(async () => {
        try {
          await api.saveCuts(videoId, nextProject);
          setSaveState('saved');
        } catch (err) {
          setSaveState('error');
          setSaveError(err instanceof Error ? err.message : String(err));
        }
      }, 380);
    },
    [],
  );

  const commitProjectChange = useCallback(
    (updater: (prev: ProjectCuts) => ProjectCuts, recordHistory = true) => {
      setProject((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        if (recordHistory) {
          setUndoStack((u) => [...u.slice(-39), prev]);
          setRedoStack([]);
        }
        if (selectedVideoId && !draggingRef.current) {
          scheduleSave(selectedVideoId, next);
        }
        return next;
      });
    },
    [selectedVideoId, scheduleSave],
  );

  const handleUndo = useCallback(() => {
    setUndoStack((stack) => {
      if (stack.length === 0 || !project) return stack;
      const previous = stack[stack.length - 1];
      setRedoStack((r) => [...r, project]);
      setProject(previous);
      if (selectedVideoId) scheduleSave(selectedVideoId, previous);
      return stack.slice(0, -1);
    });
  }, [project, selectedVideoId, scheduleSave]);

  const handleRedo = useCallback(() => {
    setRedoStack((stack) => {
      if (stack.length === 0 || !project) return stack;
      const next = stack[stack.length - 1];
      setUndoStack((u) => [...u, project]);
      setProject(next);
      if (selectedVideoId) scheduleSave(selectedVideoId, next);
      return stack.slice(0, -1);
    });
  }, [project, selectedVideoId, scheduleSave]);

  const duration = activeVideo?.metadata?.duration ?? 0;
  const fps = activeVideo?.metadata?.fps ?? 25;
  const cuts = project?.cuts ?? [];
  const settings = project?.settings ?? DEFAULT_SETTINGS;

  const keptSegments = useMemo(
    () => computeKeptSegments(duration, cuts),
    [duration, cuts],
  );

  const editedDuration = useMemo(
    () => getTotalEditedDuration(keptSegments),
    [keptSegments],
  );

  const handleUpdateCut = useCallback(
    (id: string, patch: Partial<CutItem>) => {
      commitProjectChange((prev) => ({
        ...prev,
        cuts: prev.cuts.map((c) => (c.id === id ? { ...c, ...patch } : c)),
      }));
    },
    [commitProjectChange],
  );

  const handleUpdateCutLive = useCallback(
    (id: string, start: number, end: number) => {
      if (!draggingRef.current && project) {
        draggingRef.current = true;
        dragSnapshotRef.current = project;
      }
      setProject((prev) =>
        prev
          ? {
              ...prev,
              cuts: prev.cuts.map((c) => (c.id === id ? { ...c, start, end } : c)),
            }
          : prev,
      );
    },
    [project],
  );

  const handleCommitCutDrag = useCallback(() => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    const beforeDrag = dragSnapshotRef.current;
    dragSnapshotRef.current = null;
    if (beforeDrag) {
      setUndoStack((u) => [...u.slice(-39), beforeDrag]);
      setRedoStack([]);
    }
    if (selectedVideoId && project) {
      scheduleSave(selectedVideoId, project);
    }
  }, [selectedVideoId, project, scheduleSave]);

  const handleDeleteCut = useCallback(
    (id: string) => {
      commitProjectChange((prev) => ({
        ...prev,
        cuts: prev.cuts.filter((c) => c.id !== id),
      }));
      setSelectedCutId((sel) => (sel === id ? null : sel));
    },
    [commitProjectChange],
  );

  const handleCreateCutRange = useCallback(
    (start: number, end: number, label = '', category = 'custom', reason = '') => {
      const s = Math.max(0, Math.min(duration, Math.min(start, end)));
      const e = Math.max(0, Math.min(duration, Math.max(start, end)));
      if (e - s < 0.1) return;

      const newCut: CutItem = {
        id: createCutId(),
        start: Math.round(s * 100) / 100,
        end: Math.round(e * 100) / 100,
        enabled: true,
        category,
        label: label || 'Manual cut',
        reason,
        source: 'user',
      };

      commitProjectChange((prev) => ({
        ...prev,
        cuts: [...prev.cuts, newCut].sort((a, b) => a.start - b.start),
      }));
      setSelectedCutId(newCut.id);
      setSidebarTab('cuts');
    },
    [duration, commitProjectChange],
  );

  const handleAddCutAtPlayhead = useCallback(() => {
    const start = currentTime;
    const end = Math.min(duration, currentTime + 3.0);
    handleCreateCutRange(start, end, 'Manual cut');
  }, [currentTime, duration, handleCreateCutRange]);

  const handleAddCutFromMarks = useCallback(() => {
    if (markIn === null || markOut === null) return;
    handleCreateCutRange(markIn, markOut, 'Marked cut');
    setMarkIn(null);
    setMarkOut(null);
  }, [markIn, markOut, handleCreateCutRange]);

  const handleCutSegment = useCallback(
    (seg: TranscriptSegment) => {
      handleCreateCutRange(
        seg.start,
        seg.end,
        seg.text.slice(0, 44) + (seg.text.length > 44 ? '…' : ''),
        'custom',
        `Transcript cut: "${seg.text}"`,
      );
    },
    [handleCreateCutRange],
  );

  const handleUpdateSettings = useCallback(
    (patch: Partial<EditSettings>) => {
      commitProjectChange((prev) => ({
        ...prev,
        settings: { ...prev.settings, ...patch },
      }));
    },
    [commitProjectChange],
  );

  const handlePreviewTransition = useCallback(
    (cut: CutItem) => {
      setExportPreview(null);
      setPlaybackMode('preview');
      setSelectedCutId(cut.id);
      const leadIn = cut.start > 2.2 ? cut.start - 2.2 : cut.end;
      requestSeek(leadIn, true);
    },
    [requestSeek],
  );

  const handleInspectCutRaw = useCallback(
    (cut: CutItem) => {
      setExportPreview(null);
      setPlaybackMode('original');
      setSelectedCutId(cut.id);
      requestSeek(cut.start, true);
    },
    [requestSeek],
  );

  const handleJumpCut = useCallback(
    (direction: 'prev' | 'next') => {
      const sorted = [...cuts].sort((a, b) => a.start - b.start);
      if (sorted.length === 0) return;

      if (direction === 'next') {
        const next = sorted.find((c) => c.start > currentTime + 0.5) ?? sorted[0];
        setSelectedCutId(next.id);
        requestSeek(Math.max(0, next.start - 1.5), false);
      } else {
        const prev =
          [...sorted].reverse().find((c) => c.start < currentTime - 1.8) ??
          sorted[sorted.length - 1];
        setSelectedCutId(prev.id);
        requestSeek(Math.max(0, prev.start - 1.5), false);
      }
    },
    [cuts, currentTime, requestSeek],
  );

  const handleStartTranscribe = useCallback(
    async (language: string, force: boolean) => {
      if (!selectedVideoId) return;
      try {
        const job = await api.startTranscribe(selectedVideoId, language, force);
        setTranscribeJob(job);
        const cleanup = api.subscribeJob(job.jobId, async (snap) => {
          setTranscribeJob(snap);
          if (snap.status === 'completed') {
            const tr = await api.getTranscript(selectedVideoId);
            setTranscript(tr);
            void loadVideos(true);
          }
        });
        jobCleanupsRef.current.push(cleanup);
      } catch (err) {
        setTranscribeJob({
          jobId: 'err',
          videoId: selectedVideoId,
          kind: 'transcribe',
          status: 'failed',
          percent: 0,
          stage: 'Failed',
          message: null,
          error: err instanceof Error ? err.message : String(err),
          outputFileName: null,
          outputPath: null,
          startedAtUtc: new Date().toISOString(),
          completedAtUtc: new Date().toISOString(),
          logTail: [],
        });
      }
    },
    [selectedVideoId, loadVideos],
  );

  const handleStartExport = useCallback(
    async (outputFileName: string, exportSettings: EditSettings) => {
      if (!selectedVideoId || !project) return;
      try {
        // Ensure latest cuts are saved first
        await api.saveCuts(selectedVideoId, { ...project, settings: exportSettings });
        setSaveState('saved');

        const job = await api.startExport(selectedVideoId, outputFileName, exportSettings);
        setExportJob(job);
        const cleanup = api.subscribeJob(job.jobId, async (snap) => {
          setExportJob(snap);
          if (snap.status === 'completed') {
            const detail = await api.getVideo(selectedVideoId);
            setActiveVideo(detail.video);
            void loadVideos(true);
          }
        });
        jobCleanupsRef.current.push(cleanup);
      } catch (err) {
        setExportJob({
          jobId: 'err',
          videoId: selectedVideoId,
          kind: 'export',
          status: 'failed',
          percent: 0,
          stage: 'Failed',
          message: null,
          error: err instanceof Error ? err.message : String(err),
          outputFileName: null,
          outputPath: null,
          startedAtUtc: new Date().toISOString(),
          completedAtUtc: new Date().toISOString(),
          logTail: [],
        });
      }
    },
    [selectedVideoId, project, loadVideos],
  );

  // Global keyboard shortcuts (standard NLE keys)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        if (inInput) return;
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }

      if (inInput) return;

      if (e.code === 'Space') {
        e.preventDefault();
        const playBtn = document.querySelector<HTMLButtonElement>('.preview__play-btn');
        playBtn?.click();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        requestSeek(currentTime - (e.shiftKey ? 5 : 1), false);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        requestSeek(currentTime + (e.shiftKey ? 5 : 1), false);
      } else if (e.key === ',') {
        e.preventDefault();
        requestSeek(currentTime - 1 / fps, false);
      } else if (e.key === '.') {
        e.preventDefault();
        requestSeek(currentTime + 1 / fps, false);
      } else if (e.key === '[') {
        e.preventDefault();
        setMarkIn(currentTime);
      } else if (e.key === ']') {
        e.preventDefault();
        setMarkOut(currentTime);
      } else if (e.key.toLowerCase() === 'c' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        if (markIn !== null && markOut !== null && Math.abs(markOut - markIn) >= 0.1) {
          handleAddCutFromMarks();
        } else {
          handleAddCutAtPlayhead();
        }
      } else if (e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setPlaybackMode((m) => (m === 'preview' ? 'original' : 'preview'));
      } else if ((e.key === 'Backspace' || e.key === 'Delete') && selectedCutId) {
        e.preventDefault();
        handleDeleteCut(selectedCutId);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    currentTime,
    fps,
    markIn,
    markOut,
    selectedCutId,
    handleUndo,
    handleRedo,
    handleAddCutAtPlayhead,
    handleAddCutFromMarks,
    handleDeleteCut,
    requestSeek,
  ]);

  const enabledCutCount = cuts.filter((c) => c.enabled).length;
  const activeJob =
    exportJob?.status === 'running'
      ? exportJob
      : transcribeJob?.status === 'running'
        ? transcribeJob
        : null;

  return (
    <div className="app">
      <TopBar
        videos={videos}
        selectedVideoId={selectedVideoId}
        onSelectVideo={setSelectedVideoId}
        onRefreshVideos={() => void loadVideos(true)}
        originalDuration={duration}
        editedDuration={editedDuration}
        enabledCutCount={enabledCutCount}
        totalCutCount={cuts.length}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        saveState={saveState}
        saveError={saveError}
        hasTranscript={Boolean(transcript)}
        activeJob={activeJob}
        onOpenTranscribe={() => setSidebarTab('transcript')}
        onOpenExport={() => setExportModalOpen(true)}
      />

      {bootError && (
        <div className="app__error-banner">
          Could not reach backend API: {bootError}. Ensure the ASP.NET Core server is running on
          port 5080.
        </div>
      )}

      <main className="app__workspace">
        <div className="app__stage">
          <VideoPreview
            videoUrl={selectedVideoId ? api.streamUrl(selectedVideoId) : null}
            exportPreviewUrl={exportPreview?.streamUrl ?? null}
            exportPreviewName={exportPreview?.fileName ?? null}
            onExitExportPreview={() => setExportPreview(null)}
            duration={duration}
            fps={fps}
            cuts={cuts}
            keptSegments={keptSegments}
            settings={settings}
            playbackMode={playbackMode}
            onChangePlaybackMode={setPlaybackMode}
            currentTime={currentTime}
            isPlaying={isPlaying}
            onTimeUpdate={setCurrentTime}
            onPlayingChange={setIsPlaying}
            seekRequest={seekRequest}
            onJumpCut={handleJumpCut}
          />
        </div>

        <aside className="app__sidebar">
          <div className="app__sidebar-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={sidebarTab === 'cuts'}
              className={sidebarTab === 'cuts' ? 'is-active' : ''}
              onClick={() => setSidebarTab('cuts')}
            >
              <Scissors size={13} />
              <span>Cuts ({cuts.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sidebarTab === 'transcript'}
              className={sidebarTab === 'transcript' ? 'is-active' : ''}
              onClick={() => setSidebarTab('transcript')}
            >
              <FileText size={13} />
              <span>
                Transcript{transcript ? ` (${transcript.segments.length})` : ''}
              </span>
            </button>
          </div>

          <div className="app__sidebar-body">
            {sidebarTab === 'cuts' ? (
              <CutsPanel
                cuts={cuts}
                summary={project?.summary ?? ''}
                settings={settings}
                duration={duration}
                currentTime={currentTime}
                selectedCutId={selectedCutId}
                markIn={markIn}
                markOut={markOut}
                onSelectCut={(id) => {
                  setSelectedCutId(id);
                  const found = cuts.find((c) => c.id === id);
                  if (found) requestSeek(found.start, false);
                }}
                onUpdateCut={handleUpdateCut}
                onDeleteCut={handleDeleteCut}
                onAddCutAtPlayhead={handleAddCutAtPlayhead}
                onAddCutFromMarks={handleAddCutFromMarks}
                onPreviewTransition={handlePreviewTransition}
                onInspectCutRaw={handleInspectCutRaw}
                onUpdateSettings={handleUpdateSettings}
              />
            ) : (
              <TranscriptPanel
                transcript={transcript}
                cuts={cuts}
                currentTime={currentTime}
                transcribeJob={transcribeJob}
                onSeek={(time, autoPlay) => {
                  setExportPreview(null);
                  requestSeek(time, autoPlay);
                }}
                onCutSegment={handleCutSegment}
                onStartTranscribe={handleStartTranscribe}
              />
            )}
          </div>
        </aside>
      </main>

      <Timeline
        duration={duration}
        currentTime={currentTime}
        cuts={cuts}
        keptSegments={keptSegments}
        settings={settings}
        waveform={waveform}
        filmstrip={filmstrip}
        selectedCutId={selectedCutId}
        markIn={markIn}
        markOut={markOut}
        onSeek={(time, autoPlay) => {
          setExportPreview(null);
          requestSeek(time, autoPlay);
        }}
        onSelectCut={setSelectedCutId}
        onUpdateCutLive={handleUpdateCutLive}
        onCommitCutDrag={handleCommitCutDrag}
        onCreateCutRange={handleCreateCutRange}
        onPreviewTransition={handlePreviewTransition}
        onSetMarkIn={setMarkIn}
        onSetMarkOut={setMarkOut}
      />

      <ExportModal
        open={exportModalOpen}
        videoFileName={activeVideo?.fileName ?? 'video.mp4'}
        originalDuration={duration}
        editedDuration={editedDuration}
        enabledCutCount={enabledCutCount}
        settings={settings}
        exportsList={activeVideo?.exports ?? []}
        exportJob={exportJob}
        onClose={() => setExportModalOpen(false)}
        onUpdateSettings={handleUpdateSettings}
        onStartExport={handleStartExport}
        onWatchExport={(exp) => setExportPreview(exp)}
      />
    </div>
  );
}
