import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Mic, Scissors, Search, Sparkles } from 'lucide-react';
import type { CutItem, JobSnapshot, TranscriptDocument, TranscriptSegment } from '../types';
import { formatTimecode } from '../utils/time';
import '../styles/TranscriptPanel.scss';

interface TranscriptPanelProps {
  transcript: TranscriptDocument | null;
  cuts: CutItem[];
  currentTime: number;
  transcribeJob: JobSnapshot | null;
  onSeek: (time: number, autoPlay?: boolean) => void;
  onCutSegment: (segment: TranscriptSegment) => void;
  onStartTranscribe: (language: string, force: boolean) => void;
}

export function TranscriptPanel({
  transcript,
  cuts,
  currentTime,
  transcribeJob,
  onSeek,
  onCutSegment,
  onStartTranscribe,
}: TranscriptPanelProps) {
  const [query, setQuery] = useState('');
  const [followPlayhead, setFollowPlayhead] = useState(true);
  const [language, setLanguage] = useState('de');
  const activeRef = useRef<HTMLDivElement | null>(null);

  const activeSegmentId = useMemo(() => {
    if (!transcript) return null;
    const hit = transcript.segments.find((s) => currentTime >= s.start && currentTime <= s.end + 0.15);
    return hit?.id ?? null;
  }, [transcript, currentTime]);

  useEffect(() => {
    if (followPlayhead && activeRef.current) {
      activeRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [activeSegmentId, followPlayhead]);

  const filtered = useMemo(() => {
    if (!transcript) return [];
    const q = query.trim().toLowerCase();
    if (!q) return transcript.segments;
    return transcript.segments.filter((s) => s.text.toLowerCase().includes(q));
  }, [transcript, query]);

  const isRunning = transcribeJob?.status === 'running';

  const getSegmentCutOverlap = (seg: TranscriptSegment): CutItem | undefined => {
    const segMid = (seg.start + seg.end) / 2;
    return cuts.find((c) => segMid >= c.start && segMid <= c.end);
  };

  return (
    <div className="transcript-panel">
      <div className="transcript-panel__toolbar">
        <div className="transcript-panel__search">
          <Search size={13} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search transcript..."
          />
        </div>

        <label className="transcript-panel__follow">
          <input
            type="checkbox"
            checked={followPlayhead}
            onChange={(e) => setFollowPlayhead(e.target.checked)}
          />
          <span>Follow</span>
        </label>
      </div>

      {isRunning && transcribeJob && (
        <div className="transcript-panel__progress">
          <div className="transcript-panel__progress-top">
            <Loader2 size={13} className="spin" />
            <span>{transcribeJob.stage}</span>
            <span className="transcript-panel__pct">{Math.round(transcribeJob.percent)}%</span>
          </div>
          <div className="transcript-panel__bar">
            <div style={{ width: `${transcribeJob.percent}%` }} />
          </div>
        </div>
      )}

      {!transcript ? (
        <div className="transcript-panel__empty">
          <Mic size={28} className="transcript-panel__empty-icon" />
          <h3>No transcript yet</h3>
          <p>Run local whisper-cpp transcription to inspect speech and create text-based cuts.</p>
          <div className="transcript-panel__transcribe-form">
            <select value={language} onChange={(e) => setLanguage(e.target.value)}>
              <option value="de">Deutsch (de)</option>
              <option value="en">English (en)</option>
              <option value="auto">Auto-detect</option>
            </select>
            <button
              type="button"
              className="transcript-panel__run-btn"
              onClick={() => onStartTranscribe(language, false)}
              disabled={isRunning}
            >
              <Sparkles size={13} />
              <span>{isRunning ? 'Transcribing...' : 'Transcribe Video'}</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="transcript-panel__meta">
            <span>
              {transcript.segments.length} segments · {transcript.language.toUpperCase()} ·{' '}
              {transcript.model}
            </span>
            <button
              type="button"
              className="transcript-panel__rerun"
              onClick={() => onStartTranscribe(transcript.language || language, true)}
              disabled={isRunning}
              title="Re-run whisper-cli transcription"
            >
              Re-run
            </button>
          </div>

          <div className="transcript-panel__list">
            {filtered.map((seg) => {
              const overlapCut = getSegmentCutOverlap(seg);
              const isActive = seg.id === activeSegmentId;
              const isCutOut = Boolean(overlapCut?.enabled);
              const isDisabledCut = Boolean(overlapCut && !overlapCut.enabled);

              return (
                <div
                  key={seg.id}
                  ref={isActive ? activeRef : null}
                  className={`transcript-seg ${isActive ? 'is-active' : ''} ${
                    isCutOut ? 'is-cut' : ''
                  } ${isDisabledCut ? 'is-disabled-cut' : ''}`}
                  onClick={() => onSeek(seg.start, false)}
                >
                  <div className="transcript-seg__top">
                    <span className="transcript-seg__time">{formatTimecode(seg.start, 1)}</span>
                    {overlapCut && (
                      <span
                        className={`transcript-seg__cut-pill ${
                          overlapCut.enabled ? '' : 'is-muted'
                        }`}
                      >
                        {overlapCut.enabled ? 'Cut' : 'Kept (cut off)'}
                      </span>
                    )}
                    {!isCutOut && (
                      <button
                        type="button"
                        className="transcript-seg__cut-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          onCutSegment(seg);
                        }}
                        title="Add cut covering this segment"
                      >
                        <Scissors size={11} />
                        <span>Cut</span>
                      </button>
                    )}
                  </div>
                  <p className="transcript-seg__text">{seg.text}</p>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
