import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Film,
  Loader2,
  Play,
  X,
} from 'lucide-react';
import type { EditSettings, ExportedFileInfo, JobSnapshot } from '../types';
import { formatBytes, formatTimecode } from '../utils/time';
import '../styles/ExportModal.scss';

interface ExportModalProps {
  open: boolean;
  videoFileName: string;
  originalDuration: number;
  editedDuration: number;
  enabledCutCount: number;
  settings: EditSettings;
  exportsList: ExportedFileInfo[];
  exportJob: JobSnapshot | null;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<EditSettings>) => void;
  onStartExport: (outputFileName: string, settings: EditSettings) => void;
  onWatchExport: (exp: ExportedFileInfo) => void;
}

export function ExportModal({
  open,
  videoFileName,
  originalDuration,
  editedDuration,
  enabledCutCount,
  settings,
  exportsList,
  exportJob,
  onClose,
  onUpdateSettings,
  onStartExport,
  onWatchExport,
}: ExportModalProps) {
  const defaultOut = videoFileName.replace(/\.[^.]+$/, '') + '-cut.mp4';
  const [outputName, setOutputName] = useState(defaultOut);

  useEffect(() => {
    setOutputName(defaultOut);
  }, [defaultOut]);

  if (!open) return null;

  const isRunning = exportJob?.status === 'running';
  const removed = Math.max(0, originalDuration - editedDuration);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="export-modal" onClick={(e) => e.stopPropagation()}>
        <header className="export-modal__header">
          <div className="export-modal__title">
            <Film size={16} />
            <h2>Export Cut Video</h2>
          </div>
          <button type="button" className="export-modal__close" onClick={onClose}>
            <X size={16} />
          </button>
        </header>

        <div className="export-modal__body">
          <div className="export-modal__summary-grid">
            <div>
              <span>Original</span>
              <strong>{formatTimecode(originalDuration, 1)}</strong>
            </div>
            <div>
              <span>Removed ({enabledCutCount} cuts)</span>
              <strong className="is-red">-{formatTimecode(removed, 1)}</strong>
            </div>
            <div>
              <span>Final Output</span>
              <strong className="is-teal">{formatTimecode(editedDuration, 1)}</strong>
            </div>
          </div>

          <div className="export-modal__field">
            <label htmlFor="export-filename">Output filename (saved in exports/)</label>
            <input
              id="export-filename"
              type="text"
              value={outputName}
              onChange={(e) => setOutputName(e.target.value)}
              disabled={isRunning}
            />
          </div>

          <div className="export-modal__row">
            <div className="export-modal__field">
              <label htmlFor="export-fadein">Fade in from black (s)</label>
              <input
                id="export-fadein"
                type="number"
                min={0}
                max={10}
                step={0.1}
                value={settings.fadeInSeconds}
                disabled={isRunning}
                onChange={(e) =>
                  onUpdateSettings({
                    fadeInSeconds: Math.max(0, Math.min(10, Number.parseFloat(e.target.value) || 0)),
                  })
                }
              />
            </div>

            <div className="export-modal__field">
              <label htmlFor="export-fadeout">Fade out to black (s)</label>
              <input
                id="export-fadeout"
                type="number"
                min={0}
                max={10}
                step={0.1}
                value={settings.fadeOutSeconds}
                disabled={isRunning}
                onChange={(e) =>
                  onUpdateSettings({
                    fadeOutSeconds: Math.max(0, Math.min(10, Number.parseFloat(e.target.value) || 0)),
                  })
                }
              />
            </div>

            <div className="export-modal__field">
              <label htmlFor="export-microfade">Cut audio micro-fade (ms)</label>
              <input
                id="export-microfade"
                type="number"
                min={0}
                max={200}
                step={5}
                value={settings.cutAudioFadeMs}
                disabled={isRunning}
                onChange={(e) =>
                  onUpdateSettings({
                    cutAudioFadeMs: Math.max(0, Math.min(200, Number.parseInt(e.target.value, 10) || 0)),
                  })
                }
              />
            </div>
          </div>

          <div className="export-modal__row">
            <div className="export-modal__field">
              <label htmlFor="export-encoder">Video Encoder</label>
              <select
                id="export-encoder"
                value={settings.encoder}
                disabled={isRunning}
                onChange={(e) => onUpdateSettings({ encoder: e.target.value })}
              >
                <option value="libx264">H.264 libx264 (Constant Quality · Recommended)</option>
                <option value="h264_videotoolbox">H.264 VideoToolbox (Apple Silicon Hardware · Quality VBR)</option>
              </select>
            </div>

            <div className="export-modal__field">
              <label htmlFor="export-crf">Quality / File Size</label>
              <select
                id="export-crf"
                value={settings.crf || 23}
                disabled={isRunning}
                onChange={(e) =>
                  onUpdateSettings({ crf: Number.parseInt(e.target.value, 10) || 23 })
                }
              >
                <option value={20}>High (CRF 20 · Larger)</option>
                <option value={23}>Balanced (CRF 23 · Recommended)</option>
                <option value={25}>Compact (CRF 25 · Smaller)</option>
                <option value={28}>Smallest (CRF 28 · Web/LMS)</option>
              </select>
            </div>
          </div>

          <div className="export-modal__toggles">
            <label>
              <input
                type="checkbox"
                checked={settings.fadeAudio}
                disabled={isRunning}
                onChange={(e) => onUpdateSettings({ fadeAudio: e.target.checked })}
              />
              <span>Fade audio in &amp; out along with black video fades</span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={settings.normalizeAudio}
                disabled={isRunning}
                onChange={(e) => onUpdateSettings({ normalizeAudio: e.target.checked })}
              />
              <span>Normalize audio loudness (EBU R128 -16 LUFS — recommended for quiet recordings)</span>
            </label>
          </div>

          {exportJob && (
            <div className={`export-modal__job export-modal__job--${exportJob.status}`}>
              <div className="export-modal__job-top">
                {exportJob.status === 'running' && <Loader2 size={14} className="spin" />}
                {exportJob.status === 'completed' && <CheckCircle2 size={14} />}
                {exportJob.status === 'failed' && <AlertCircle size={14} />}
                <span>{exportJob.stage}</span>
                <span className="export-modal__pct">{Math.round(exportJob.percent)}%</span>
              </div>
              <div className="export-modal__bar">
                <div style={{ width: `${exportJob.percent}%` }} />
              </div>
              {exportJob.error && <p className="export-modal__error">{exportJob.error}</p>}
              {exportJob.logTail.length > 0 && (
                <pre className="export-modal__logs">{exportJob.logTail.slice(-4).join('\n')}</pre>
              )}
            </div>
          )}

          {exportsList.length > 0 && (
            <div className="export-modal__exports">
              <h3>Rendered Exports</h3>
              <ul>
                {exportsList.map((exp) => (
                  <li key={exp.fileName}>
                    <div className="export-modal__exp-info">
                      <strong>{exp.fileName}</strong>
                      <span>{formatBytes(exp.sizeBytes)}</span>
                    </div>
                    <div className="export-modal__exp-actions">
                      <button
                        type="button"
                        className="export-modal__small-btn"
                        onClick={() => {
                          onWatchExport(exp);
                          onClose();
                        }}
                      >
                        <Play size={12} />
                        <span>Watch</span>
                      </button>
                      <a href={exp.downloadUrl} className="export-modal__small-btn" download>
                        <Download size={12} />
                        <span>Download</span>
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <footer className="export-modal__footer">
          <button type="button" className="export-modal__btn" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="export-modal__btn export-modal__btn--primary"
            disabled={isRunning || editedDuration <= 0.1}
            onClick={() => onStartExport(outputName.trim() || defaultOut, settings)}
          >
            {isRunning ? (
              <>
                <Loader2 size={14} className="spin" />
                <span>Rendering...</span>
              </>
            ) : (
              <>
                <Download size={14} />
                <span>Render MP4</span>
              </>
            )}
          </button>
        </footer>
      </div>
    </div>
  );
}
