import {
  Download,
  Film,
  Loader2,
  Mic,
  Redo2,
  RefreshCw,
  Scissors,
  Undo2,
  Check,
  AlertCircle,
} from 'lucide-react';
import type { JobSnapshot, VideoSummary } from '../types';
import { formatTimecode } from '../utils/time';
import '../styles/TopBar.scss';

interface TopBarProps {
  videos: VideoSummary[];
  selectedVideoId: string | null;
  onSelectVideo: (id: string) => void;
  onRefreshVideos: () => void;
  originalDuration: number;
  editedDuration: number;
  enabledCutCount: number;
  totalCutCount: number;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  saveState: 'idle' | 'saving' | 'saved' | 'error';
  saveError: string | null;
  hasTranscript: boolean;
  activeJob: JobSnapshot | null;
  onOpenTranscribe: () => void;
  onOpenExport: () => void;
}

export function TopBar({
  videos,
  selectedVideoId,
  onSelectVideo,
  onRefreshVideos,
  originalDuration,
  editedDuration,
  enabledCutCount,
  totalCutCount,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  saveState,
  saveError,
  hasTranscript,
  activeJob,
  onOpenTranscribe,
  onOpenExport,
}: TopBarProps) {
  const removed = Math.max(0, originalDuration - editedDuration);

  return (
    <header className="topbar">
      <div className="topbar__left">
        <div className="topbar__brand">
          <span className="topbar__logo">
            <Scissors size={16} />
          </span>
          <span className="topbar__title">CutStudio</span>
        </div>

        <div className="topbar__video-picker">
          <Film size={14} className="topbar__picker-icon" />
          <select
            value={selectedVideoId ?? ''}
            onChange={(e) => onSelectVideo(e.target.value)}
            aria-label="Select video"
          >
            {videos.length === 0 && <option value="">No videos found in folder</option>}
            {videos.map((v) => (
              <option key={v.id} value={v.id}>
                {v.fileName}
                {v.metadata ? ` (${formatTimecode(v.metadata.duration, 0)})` : ''}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="topbar__icon-btn"
            onClick={onRefreshVideos}
            title="Rescan folder for videos"
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      <div className="topbar__center">
        {originalDuration > 0 && (
          <div className="topbar__stats">
            <span className="topbar__stat">
              <span className="topbar__stat-label">Orig</span>
              <span className="topbar__stat-val">{formatTimecode(originalDuration, 0)}</span>
            </span>
            <span className="topbar__arrow">→</span>
            <span className="topbar__stat topbar__stat--final">
              <span className="topbar__stat-label">Final</span>
              <span className="topbar__stat-val">{formatTimecode(editedDuration, 0)}</span>
            </span>
            {removed > 0.1 && (
              <span className="topbar__removed">-{formatTimecode(removed, 0)}</span>
            )}
            <span className="topbar__divider" />
            <span className="topbar__cuts-count">
              {enabledCutCount}
              {totalCutCount !== enabledCutCount ? `/${totalCutCount}` : ''} cuts
            </span>
          </div>
        )}
      </div>

      <div className="topbar__right">
        <div className="topbar__history">
          <button
            type="button"
            className="topbar__icon-btn"
            onClick={onUndo}
            disabled={!canUndo}
            title="Undo (⌘Z)"
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="topbar__icon-btn"
            onClick={onRedo}
            disabled={!canRedo}
            title="Redo (⌘⇧Z)"
          >
            <Redo2 size={14} />
          </button>
        </div>

        <div className={`topbar__save topbar__save--${saveState}`} title={saveError ?? undefined}>
          {saveState === 'saving' && (
            <>
              <Loader2 size={13} className="spin" />
              <span>Saving</span>
            </>
          )}
          {saveState === 'saved' && (
            <>
              <Check size={13} />
              <span>Saved</span>
            </>
          )}
          {saveState === 'error' && (
            <>
              <AlertCircle size={13} />
              <span>Save failed</span>
            </>
          )}
        </div>

        {!hasTranscript && (
          <button
            type="button"
            className="topbar__btn"
            onClick={onOpenTranscribe}
            disabled={!selectedVideoId}
          >
            <Mic size={14} />
            <span>Transcribe</span>
          </button>
        )}

        <button
          type="button"
          className="topbar__btn topbar__btn--primary"
          onClick={onOpenExport}
          disabled={!selectedVideoId}
        >
          {activeJob?.kind === 'export' && activeJob.status === 'running' ? (
            <>
              <Loader2 size={14} className="spin" />
              <span>Exporting {Math.round(activeJob.percent)}%</span>
            </>
          ) : (
            <>
              <Download size={14} />
              <span>Export MP4</span>
            </>
          )}
        </button>
      </div>
    </header>
  );
}
