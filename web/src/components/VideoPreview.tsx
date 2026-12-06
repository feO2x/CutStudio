import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  Film,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { CutItem, EditSettings, PlaybackMode, TimeRange } from '../types';
import {
  computeFadeBlackOpacity,
  findEnabledCutAt,
  formatTimecode,
  getTotalEditedDuration,
  sourceToEditedTime,
} from '../utils/time';
import '../styles/VideoPreview.scss';

interface VideoPreviewProps {
  videoUrl: string | null;
  exportPreviewUrl: string | null;
  exportPreviewName: string | null;
  onExitExportPreview: () => void;
  duration: number;
  fps: number;
  cuts: CutItem[];
  keptSegments: TimeRange[];
  settings: EditSettings;
  playbackMode: PlaybackMode;
  onChangePlaybackMode: (mode: PlaybackMode) => void;
  currentTime: number;
  isPlaying: boolean;
  onTimeUpdate: (time: number) => void;
  onPlayingChange: (playing: boolean) => void;
  seekRequest: { time: number; autoPlay?: boolean; nonce: number } | null;
  onJumpCut: (direction: 'prev' | 'next') => void;
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

export function VideoPreview({
  videoUrl,
  exportPreviewUrl,
  exportPreviewName,
  onExitExportPreview,
  duration,
  fps,
  cuts,
  keptSegments,
  settings,
  playbackMode,
  onChangePlaybackMode,
  currentTime,
  isPlaying,
  onTimeUpdate,
  onPlayingChange,
  seekRequest,
  onJumpCut,
}: VideoPreviewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fadeOverlayRef = useRef<HTMLDivElement | null>(null);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [skipToast, setSkipToast] = useState<string | null>(null);
  const skipToastTimerRef = useRef<number | null>(null);

  const isExportMode = Boolean(exportPreviewUrl);
  const activeSrc = exportPreviewUrl ?? videoUrl;

  // Keep latest props accessible inside rAF loop without restarting it
  const stateRef = useRef({
    cuts,
    keptSegments,
    settings,
    playbackMode,
    volume,
    muted,
    isExportMode,
  });
  stateRef.current = {
    cuts,
    keptSegments,
    settings,
    playbackMode,
    volume,
    muted,
    isExportMode,
  };

  const showSkipToast = (label: string) => {
    setSkipToast(label || 'Cut skipped');
    if (skipToastTimerRef.current) window.clearTimeout(skipToastTimerRef.current);
    skipToastTimerRef.current = window.setTimeout(() => setSkipToast(null), 1500);
  };

  const applyFadeAtTime = (t: number) => {
    const vid = videoRef.current;
    const overlay = fadeOverlayRef.current;
    const st = stateRef.current;

    if (!overlay || !vid) return;

    if (st.isExportMode || st.playbackMode === 'original') {
      overlay.style.opacity = '0';
      vid.volume = st.muted ? 0 : st.volume;
      return;
    }

    const blackOpacity = computeFadeBlackOpacity(
      t,
      st.keptSegments,
      st.settings.fadeInSeconds,
      st.settings.fadeOutSeconds,
    );
    overlay.style.opacity = blackOpacity.toFixed(3);

    const audioFactor = st.settings.fadeAudio ? Math.max(0, 1 - blackOpacity) : 1;
    vid.volume = st.muted ? 0 : Math.max(0, Math.min(1, st.volume * audioFactor));
  };

  // Apply external seek requests
  useEffect(() => {
    if (!seekRequest || !videoRef.current) return;
    const vid = videoRef.current;
    const clamped = Math.max(0, Math.min(duration || 0, seekRequest.time));
    vid.currentTime = clamped;
    onTimeUpdate(clamped);
    applyFadeAtTime(clamped);

    if (seekRequest.autoPlay) {
      vid.play().catch(() => {
        // Autoplay might be blocked if not triggered by user gesture
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seekRequest?.nonce]);

  // Apply playback rate & volume changes
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.playbackRate = speed;
    applyFadeAtTime(vid.currentTime);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speed, volume, muted, playbackMode, settings, keptSegments, isExportMode]);

  // High-frequency playback sync loop for frame-accurate cut skipping & live black fades
  useEffect(() => {
    let rafId = 0;

    const tick = () => {
      const vid = videoRef.current;
      if (vid && !vid.paused && !vid.ended) {
        const st = stateRef.current;
        let t = vid.currentTime;

        if (!st.isExportMode && st.playbackMode === 'preview' && st.keptSegments.length > 0) {
          const lastKept = st.keptSegments[st.keptSegments.length - 1];

          if (t >= lastKept.end - 0.02) {
            vid.pause();
            vid.currentTime = lastKept.end;
            t = lastKept.end;
            applyFadeAtTime(t);
            onTimeUpdate(t);
            return;
          }

          const hitCut = findEnabledCutAt(t, st.cuts);
          if (hitCut) {
            // Find the next kept segment after this cut
            const nextSeg = st.keptSegments.find((s) => s.end > hitCut.end - 0.02);
            if (nextSeg) {
              const target = Math.max(hitCut.end, nextSeg.start);
              vid.currentTime = target;
              t = target;
              showSkipToast(hitCut.label || 'Cut');
            } else {
              vid.pause();
              vid.currentTime = lastKept.end;
              t = lastKept.end;
              applyFadeAtTime(t);
              onTimeUpdate(t);
              return;
            }
          }
        }

        applyFadeAtTime(t);
        onTimeUpdate(t);
        rafId = window.requestAnimationFrame(tick);
      }
    };

    if (isPlaying) {
      rafId = window.requestAnimationFrame(tick);
    } else if (videoRef.current) {
      applyFadeAtTime(videoRef.current.currentTime);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying]);

  const handleTogglePlay = () => {
    const vid = videoRef.current;
    if (!vid) return;

    if (!vid.paused) {
      vid.pause();
      return;
    }

    // In preview mode, if we are before the first kept segment, inside a cut, or at the end -> jump cleanly
    if (!isExportMode && playbackMode === 'preview' && keptSegments.length > 0) {
      const firstKept = keptSegments[0];
      const lastKept = keptSegments[keptSegments.length - 1];
      let t = vid.currentTime;

      if (t >= lastKept.end - 0.05 || t < firstKept.start) {
        t = firstKept.start;
        vid.currentTime = t;
        onTimeUpdate(t);
      } else {
        const hit = findEnabledCutAt(t, cuts);
        if (hit) {
          const nextSeg = keptSegments.find((s) => s.end > hit.end - 0.02);
          t = nextSeg ? Math.max(hit.end, nextSeg.start) : firstKept.start;
          vid.currentTime = t;
          onTimeUpdate(t);
        }
      }
      applyFadeAtTime(t);
    }

    vid.play().catch(() => {});
  };

  const stepBy = (delta: number) => {
    const vid = videoRef.current;
    if (!vid) return;
    const next = Math.max(0, Math.min(duration || vid.duration || 0, vid.currentTime + delta));
    vid.currentTime = next;
    onTimeUpdate(next);
    applyFadeAtTime(next);
  };

  const handleRestartPreview = () => {
    const vid = videoRef.current;
    if (!vid) return;
    const start =
      !isExportMode && playbackMode === 'preview' && keptSegments.length > 0
        ? keptSegments[0].start
        : 0;
    vid.currentTime = start;
    onTimeUpdate(start);
    applyFadeAtTime(start);
    vid.play().catch(() => {});
  };

  const editedDuration = getTotalEditedDuration(keptSegments);
  const editedCurrent = sourceToEditedTime(currentTime, keptSegments);
  const currentCut = !isExportMode
    ? cuts.find((c) => currentTime >= c.start && currentTime < c.end)
    : undefined;
  const frameStep = 1 / Math.max(1, fps || 25);

  return (
    <section className="preview">
      {isExportMode && (
        <div className="preview__export-banner">
          <div className="preview__export-banner-left">
            <Film size={14} />
            <span>
              Viewing rendered export: <strong>{exportPreviewName}</strong>
            </span>
          </div>
          <button
            type="button"
            className="preview__export-banner-close"
            onClick={onExitExportPreview}
          >
            <X size={14} />
            <span>Back to Editor</span>
          </button>
        </div>
      )}

      <div className="preview__stage" onClick={handleTogglePlay}>
        {activeSrc ? (
          <div className="preview__frame">
            <video
              ref={videoRef}
              src={activeSrc}
              preload="metadata"
              playsInline
              onPlay={() => onPlayingChange(true)}
              onPause={() => onPlayingChange(false)}
              onEnded={() => onPlayingChange(false)}
              onTimeUpdate={(e) => {
                if (!isPlaying) {
                  const t = e.currentTarget.currentTime;
                  onTimeUpdate(t);
                  applyFadeAtTime(t);
                }
              }}
              onLoadedMetadata={(e) => {
                e.currentTarget.playbackRate = speed;
                applyFadeAtTime(e.currentTarget.currentTime);
              }}
            />

            <div ref={fadeOverlayRef} className="preview__fade-overlay" />

            {!isExportMode && playbackMode === 'original' && currentCut && (
              <div
                className={`preview__badge ${
                  currentCut.enabled ? 'preview__badge--cut' : 'preview__badge--disabled'
                }`}
              >
                <Scissors size={12} />
                <span>
                  {currentCut.enabled ? 'CUT' : 'DISABLED CUT'}: {currentCut.label || currentCut.category}
                </span>
              </div>
            )}

            {!isExportMode && playbackMode === 'preview' && skipToast && (
              <div className="preview__badge preview__badge--skip">
                <Scissors size={12} />
                <span>Skipped: {skipToast}</span>
              </div>
            )}

            {!isPlaying && (
              <div className="preview__center-play" aria-hidden="true">
                <Play size={28} fill="currentColor" />
              </div>
            )}
          </div>
        ) : (
          <div className="preview__empty">Select a video to begin reviewing cuts.</div>
        )}
      </div>

      <div className="preview__controls">
        <div className="preview__controls-left">
          {!isExportMode && (
            <div className="preview__mode-switch" role="group" aria-label="Playback mode">
              <button
                type="button"
                className={playbackMode === 'preview' ? 'is-active' : ''}
                onClick={() => onChangePlaybackMode('preview')}
                title="Automatically skip active cuts and preview black fade-in/out"
              >
                <Scissors size={13} />
                <span>Preview Cut</span>
              </button>
              <button
                type="button"
                className={playbackMode === 'original' ? 'is-active' : ''}
                onClick={() => onChangePlaybackMode('original')}
                title="Play full raw footage without skipping cuts"
              >
                <Eye size={13} />
                <span>Original</span>
              </button>
            </div>
          )}

          <div className="preview__timecodes">
            {!isExportMode && playbackMode === 'preview' ? (
              <>
                <span className="preview__tc-main">
                  {formatTimecode(editedCurrent, 1)}{' '}
                  <span className="preview__tc-sep">/ {formatTimecode(editedDuration, 1)}</span>
                </span>
                <span className="preview__tc-sub" title="Raw source video timestamp">
                  SRC {formatTimecode(currentTime, 1)}
                </span>
              </>
            ) : (
              <span className="preview__tc-main">
                {formatTimecode(currentTime, 1)}{' '}
                <span className="preview__tc-sep">/ {formatTimecode(duration, 1)}</span>
              </span>
            )}
          </div>
        </div>

        <div className="preview__transport">
          <button
            type="button"
            className="preview__ctrl-btn"
            onClick={handleRestartPreview}
            title="Play from edited start (with fade-in)"
          >
            <RotateCcw size={14} />
          </button>
          <button
            type="button"
            className="preview__ctrl-btn"
            onClick={() => onJumpCut('prev')}
            title="Previous cut"
            disabled={isExportMode}
          >
            <SkipBack size={14} />
          </button>
          <button
            type="button"
            className="preview__ctrl-btn"
            onClick={() => stepBy(-frameStep)}
            title="Previous frame (,)"
          >
            <ChevronLeft size={15} />
          </button>
          <button
            type="button"
            className="preview__play-btn"
            onClick={handleTogglePlay}
            title="Play / Pause (Space)"
          >
            {isPlaying ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
          </button>
          <button
            type="button"
            className="preview__ctrl-btn"
            onClick={() => stepBy(frameStep)}
            title="Next frame (.)"
          >
            <ChevronRight size={15} />
          </button>
          <button
            type="button"
            className="preview__ctrl-btn"
            onClick={() => onJumpCut('next')}
            title="Next cut"
            disabled={isExportMode}
          >
            <SkipForward size={14} />
          </button>
        </div>

        <div className="preview__controls-right">
          <div className="preview__speeds" role="group" aria-label="Playback speed">
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                className={speed === s ? 'is-active' : ''}
                onClick={() => setSpeed(s)}
              >
                {s}x
              </button>
            ))}
          </div>

          <div className="preview__volume">
            <button
              type="button"
              className="preview__ctrl-btn"
              onClick={() => setMuted((m) => !m)}
              title={muted ? 'Unmute (M)' : 'Mute (M)'}
            >
              {muted || volume === 0 ? <VolumeX size={14} /> : <Volume2 size={14} />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => {
                const v = Number.parseFloat(e.target.value);
                setVolume(v);
                if (v > 0 && muted) setMuted(false);
              }}
              aria-label="Volume"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
