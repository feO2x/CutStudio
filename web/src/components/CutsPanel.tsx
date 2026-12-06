import { useState } from 'react';
import {
  Crosshair,
  Eye,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Volume2,
} from 'lucide-react';
import type { CutItem, EditSettings } from '../types';
import { CATEGORY_META, formatTimecode, parseTimecode } from '../utils/time';
import '../styles/CutsPanel.scss';

interface CutsPanelProps {
  cuts: CutItem[];
  summary: string;
  settings: EditSettings;
  duration: number;
  currentTime: number;
  selectedCutId: string | null;
  markIn: number | null;
  markOut: number | null;
  onSelectCut: (id: string) => void;
  onUpdateCut: (id: string, patch: Partial<CutItem>) => void;
  onDeleteCut: (id: string) => void;
  onAddCutAtPlayhead: () => void;
  onAddCutFromMarks: () => void;
  onPreviewTransition: (cut: CutItem) => void;
  onInspectCutRaw: (cut: CutItem) => void;
  onUpdateSettings: (patch: Partial<EditSettings>) => void;
}

const CATEGORIES = Object.keys(CATEGORY_META);

export function CutsPanel({
  cuts,
  summary,
  settings,
  duration,
  currentTime,
  selectedCutId,
  markIn,
  markOut,
  onSelectCut,
  onUpdateCut,
  onDeleteCut,
  onAddCutAtPlayhead,
  onAddCutFromMarks,
  onPreviewTransition,
  onInspectCutRaw,
  onUpdateSettings,
}: CutsPanelProps) {
  const [editingTime, setEditingTime] = useState<Record<string, string>>({});

  const sortedCuts = [...cuts].sort((a, b) => a.start - b.start);
  const hasValidMarks = markIn !== null && markOut !== null && Math.abs(markOut - markIn) >= 0.1;

  const commitTime = (cut: CutItem, field: 'start' | 'end', raw: string) => {
    const key = `${cut.id}:${field}`;
    setEditingTime((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });

    const parsed = parseTimecode(raw);
    if (parsed === null) return;
    const clamped = Math.max(0, Math.min(duration, Math.round(parsed * 100) / 100));
    if (field === 'start') {
      onUpdateCut(cut.id, { start: Math.min(clamped, cut.end - 0.1) });
    } else {
      onUpdateCut(cut.id, { end: Math.max(clamped, cut.start + 0.1) });
    }
  };

  const nudge = (cut: CutItem, field: 'start' | 'end', delta: number) => {
    const nextVal = Math.max(0, Math.min(duration, Math.round((cut[field] + delta) * 100) / 100));
    if (field === 'start') {
      onUpdateCut(cut.id, { start: Math.min(nextVal, cut.end - 0.1) });
    } else {
      onUpdateCut(cut.id, { end: Math.max(nextVal, cut.start + 0.1) });
    }
  };

  return (
    <div className="cuts-panel">
      <div className="cuts-panel__fades">
        <div className="cuts-panel__fades-header">
          <span>Fades (Black)</span>
          <label className="cuts-panel__audio-toggle">
            <input
              type="checkbox"
              checked={settings.fadeAudio}
              onChange={(e) => onUpdateSettings({ fadeAudio: e.target.checked })}
            />
            <Volume2 size={12} />
            <span>Fade audio</span>
          </label>
        </div>
        <div className="cuts-panel__fades-grid">
          <label className="cuts-panel__fade-field">
            <span>Fade In</span>
            <div className="cuts-panel__fade-input">
              <input
                type="number"
                min={0}
                max={10}
                step={0.1}
                value={settings.fadeInSeconds}
                onChange={(e) =>
                  onUpdateSettings({
                    fadeInSeconds: Math.max(0, Math.min(10, Number.parseFloat(e.target.value) || 0)),
                  })
                }
              />
              <span className="cuts-panel__unit">s</span>
            </div>
          </label>
          <label className="cuts-panel__fade-field">
            <span>Fade Out</span>
            <div className="cuts-panel__fade-input">
              <input
                type="number"
                min={0}
                max={10}
                step={0.1}
                value={settings.fadeOutSeconds}
                onChange={(e) =>
                  onUpdateSettings({
                    fadeOutSeconds: Math.max(0, Math.min(10, Number.parseFloat(e.target.value) || 0)),
                  })
                }
              />
              <span className="cuts-panel__unit">s</span>
            </div>
          </label>
        </div>
      </div>

      <div className="cuts-panel__actions">
        <button type="button" className="cuts-panel__add-btn" onClick={onAddCutAtPlayhead}>
          <Plus size={14} />
          <span>Add Cut at {formatTimecode(currentTime, 1)}</span>
        </button>
        {hasValidMarks && (
          <button
            type="button"
            className="cuts-panel__add-btn cuts-panel__add-btn--accent"
            onClick={onAddCutFromMarks}
          >
            <span>Cut In→Out</span>
          </button>
        )}
      </div>

      {summary && (
        <div className="cuts-panel__summary">
          <Sparkles size={13} className="cuts-panel__summary-icon" />
          <p>{summary}</p>
        </div>
      )}

      <div className="cuts-panel__list">
        {sortedCuts.length === 0 ? (
          <div className="cuts-panel__empty">
            No cuts yet. Add a cut at the playhead, mark In/Out with <code>[</code> / <code>]</code>,
            or Shift+Drag on the timeline.
          </div>
        ) : (
          sortedCuts.map((cut, index) => {
            const meta = CATEGORY_META[cut.category] ?? CATEGORY_META.custom;
            const isSelected = cut.id === selectedCutId;
            const cutDur = Math.max(0, cut.end - cut.start);
            const startKey = `${cut.id}:start`;
            const endKey = `${cut.id}:end`;

            return (
              <article
                key={cut.id}
                className={`cut-card ${isSelected ? 'is-selected' : ''} ${
                  !cut.enabled ? 'is-disabled' : ''
                }`}
                onClick={() => onSelectCut(cut.id)}
              >
                <div className="cut-card__header">
                  <div className="cut-card__header-left">
                    <label
                      className="cut-card__toggle"
                      onClick={(e) => e.stopPropagation()}
                      title={cut.enabled ? 'Disable this cut' : 'Enable this cut'}
                    >
                      <input
                        type="checkbox"
                        checked={cut.enabled}
                        onChange={(e) => onUpdateCut(cut.id, { enabled: e.target.checked })}
                      />
                      <span className="cut-card__index">#{index + 1}</span>
                    </label>

                    <select
                      className="cut-card__category"
                      style={{
                        borderColor: `${meta.color}66`,
                        color: meta.color,
                        backgroundColor: `${meta.color}18`,
                      }}
                      value={cut.category}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => onUpdateCut(cut.id, { category: e.target.value })}
                    >
                      {CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {CATEGORY_META[cat].label}
                        </option>
                      ))}
                    </select>

                    {cut.source === 'ai' && (
                      <span className="cut-card__ai-tag" title="Proposed by AI analysis">
                        AI
                      </span>
                    )}
                  </div>

                  <div className="cut-card__header-right">
                    <span className="cut-card__dur">-{formatTimecode(cutDur, 1)}</span>
                    <button
                      type="button"
                      className="cut-card__icon-btn cut-card__icon-btn--play"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPreviewTransition(cut);
                      }}
                      title="Preview transition (plays 2s before cut across splice)"
                    >
                      <Play size={12} fill="currentColor" />
                    </button>
                    <button
                      type="button"
                      className="cut-card__icon-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onInspectCutRaw(cut);
                      }}
                      title="Inspect removed footage in Original mode"
                    >
                      <Eye size={13} />
                    </button>
                    <button
                      type="button"
                      className="cut-card__icon-btn cut-card__icon-btn--danger"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteCut(cut.id);
                      }}
                      title="Delete cut"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>

                <input
                  type="text"
                  className="cut-card__label-input"
                  value={cut.label}
                  placeholder="Cut label..."
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => onUpdateCut(cut.id, { label: e.target.value })}
                />

                {cut.reason && <p className="cut-card__reason">{cut.reason}</p>}

                <div className="cut-card__times" onClick={(e) => e.stopPropagation()}>
                  <div className="cut-card__time-group">
                    <span className="cut-card__time-lbl">In</span>
                    <button
                      type="button"
                      className="cut-card__nudge"
                      onClick={() => nudge(cut, 'start', -0.1)}
                      title="-0.1s"
                    >
                      -
                    </button>
                    <input
                      type="text"
                      className="cut-card__time-input"
                      value={editingTime[startKey] ?? formatTimecode(cut.start, 2)}
                      onFocus={(e) =>
                        setEditingTime((prev) => ({ ...prev, [startKey]: e.target.value }))
                      }
                      onChange={(e) =>
                        setEditingTime((prev) => ({ ...prev, [startKey]: e.target.value }))
                      }
                      onBlur={(e) => commitTime(cut, 'start', e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      }}
                    />
                    <button
                      type="button"
                      className="cut-card__nudge"
                      onClick={() => nudge(cut, 'start', 0.1)}
                      title="+0.1s"
                    >
                      +
                    </button>
                    <button
                      type="button"
                      className="cut-card__nudge"
                      onClick={() =>
                        onUpdateCut(cut.id, { start: Math.min(currentTime, cut.end - 0.1) })
                      }
                      title="Set start to current playhead"
                    >
                      <Crosshair size={11} />
                    </button>
                  </div>

                  <span className="cut-card__time-arrow">→</span>

                  <div className="cut-card__time-group">
                    <span className="cut-card__time-lbl">Out</span>
                    <button
                      type="button"
                      className="cut-card__nudge"
                      onClick={() => nudge(cut, 'end', -0.1)}
                      title="-0.1s"
                    >
                      -
                    </button>
                    <input
                      type="text"
                      className="cut-card__time-input"
                      value={editingTime[endKey] ?? formatTimecode(cut.end, 2)}
                      onFocus={(e) =>
                        setEditingTime((prev) => ({ ...prev, [endKey]: e.target.value }))
                      }
                      onChange={(e) =>
                        setEditingTime((prev) => ({ ...prev, [endKey]: e.target.value }))
                      }
                      onBlur={(e) => commitTime(cut, 'end', e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      }}
                    />
                    <button
                      type="button"
                      className="cut-card__nudge"
                      onClick={() => nudge(cut, 'end', 0.1)}
                      title="+0.1s"
                    >
                      +
                    </button>
                    <button
                      type="button"
                      className="cut-card__nudge"
                      onClick={() =>
                        onUpdateCut(cut.id, { end: Math.max(currentTime, cut.start + 0.1) })
                      }
                      title="Set end to current playhead"
                    >
                      <Crosshair size={11} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
