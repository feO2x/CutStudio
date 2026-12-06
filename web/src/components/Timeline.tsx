import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Film,
  Maximize2,
  Scissors,
  ZoomIn,
  ZoomOut,
  X,
} from 'lucide-react';
import type {
  CutItem,
  EditSettings,
  FilmstripManifest,
  TimeRange,
  WaveformDocument,
} from '../types';
import { formatTimecode } from '../utils/time';
import '../styles/Timeline.scss';

interface TimelineProps {
  duration: number;
  currentTime: number;
  cuts: CutItem[];
  keptSegments: TimeRange[];
  settings: EditSettings;
  waveform: WaveformDocument | null;
  filmstrip: FilmstripManifest | null;
  selectedCutId: string | null;
  markIn: number | null;
  markOut: number | null;
  onSeek: (time: number, autoPlay?: boolean) => void;
  onSelectCut: (id: string | null) => void;
  onUpdateCutLive: (id: string, start: number, end: number) => void;
  onCommitCutDrag: () => void;
  onCreateCutRange: (start: number, end: number) => void;
  onPreviewTransition: (cut: CutItem) => void;
  onSetMarkIn: (time: number | null) => void;
  onSetMarkOut: (time: number | null) => void;
}

type DragState =
  | { kind: 'scrub' }
  | { kind: 'cut-left'; cutId: string; origStart: number; origEnd: number }
  | { kind: 'cut-right'; cutId: string; origStart: number; origEnd: number }
  | { kind: 'paint'; anchorTime: number; currentTime: number };

function pickRulerStep(pxPerSec: number): number {
  const candidates = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  for (const step of candidates) {
    if (step * pxPerSec >= 78) return step;
  }
  return 600;
}

export function Timeline({
  duration,
  currentTime,
  cuts,
  keptSegments,
  settings,
  waveform,
  filmstrip,
  selectedCutId,
  markIn,
  markOut,
  onSeek,
  onSelectCut,
  onUpdateCutLive,
  onCommitCutDrag,
  onCreateCutRange,
  onPreviewTransition,
  onSetMarkIn,
  onSetMarkOut,
}: TimelineProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [viewportWidth, setViewportWidth] = useState(1000);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [showFilmstrip, setShowFilmstrip] = useState(true);
  const [showWaveform, setShowWaveform] = useState(true);
  const [paintPreview, setPaintPreview] = useState<TimeRange | null>(null);

  const dragRef = useRef<DragState | null>(null);

  // Measure timeline viewport width
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setViewportWidth(w);
    });
    ro.observe(el);
    setViewportWidth(el.clientWidth || 1000);
    return () => ro.disconnect();
  }, []);

  const safeDuration = Math.max(1, duration || 1);
  const trackWidth = Math.max(viewportWidth, Math.round(viewportWidth * zoom));
  const pxPerSec = trackWidth / safeDuration;

  const timeToPx = useCallback((t: number) => t * pxPerSec, [pxPerSec]);

  const clientXToTime = useCallback(
    (clientX: number) => {
      const track = trackRef.current;
      if (!track) return 0;
      const rect = track.getBoundingClientRect();
      const relX = Math.max(0, Math.min(trackWidth, clientX - rect.left));
      return (relX / trackWidth) * safeDuration;
    },
    [trackWidth, safeDuration],
  );

  // Auto-keep playhead visible while scrolling/playing when zoomed in
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || zoom <= 1.05 || dragRef.current) return;
    const playX = currentTime * pxPerSec;
    const leftEdge = scroller.scrollLeft;
    const rightEdge = leftEdge + viewportWidth;
    if (playX < leftEdge + 30 || playX > rightEdge - 60) {
      scroller.scrollLeft = Math.max(0, playX - viewportWidth * 0.25);
    }
  }, [currentTime, pxPerSec, viewportWidth, zoom]);

  // Draw crisp retina audio waveform for visible scroll slice only (never exceeds GPU canvas limits)
  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas || !showWaveform || !waveform || waveform.peaks.length === 0) return;

    const dpr = window.devicePixelRatio || 1;
    const cssW = Math.max(1, Math.ceil(viewportWidth));
    const cssH = 64;

    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    // Subtle center axis
    const midY = cssH / 2;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.fillRect(0, midY, cssW, 1);

    const peaks = waveform.peaks;
    const sps = waveform.samplesPerSecond;
    const enabledCuts = cuts.filter((c) => c.enabled);
    const barStep = 2; // 2px bars for clean studio look

    for (let x = 0; x < cssW; x += barStep) {
      const worldX = scrollLeft + x;
      if (worldX > trackWidth) break;

      const t0 = worldX / pxPerSec;
      const t1 = (worldX + barStep) / pxPerSec;
      const i0 = Math.max(0, Math.floor(t0 * sps));
      const i1 = Math.min(peaks.length - 1, Math.max(i0, Math.floor(t1 * sps)));

      let peak = 0;
      for (let i = i0; i <= i1; i++) {
        if (peaks[i] > peak) peak = peaks[i];
      }

      const barH = Math.max(2, peak * (cssH - 8));
      const midTime = (t0 + t1) / 2;
      const inCut = enabledCuts.some((c) => midTime >= c.start && midTime <= c.end);

      ctx.fillStyle = inCut ? 'rgba(248, 113, 113, 0.36)' : 'rgba(45, 212, 191, 0.78)';
      ctx.fillRect(x, midY - barH / 2, 1.5, barH);
    }

    ctx.restore();
  }, [waveform, showWaveform, viewportWidth, scrollLeft, trackWidth, pxPerSec, cuts]);

  // Global pointer drag handlers
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;

      const t = clientXToTime(e.clientX);
      if (drag.kind === 'scrub') {
        onSeek(t, false);
      } else if (drag.kind === 'cut-left') {
        const clamped = Math.max(0, Math.min(drag.origEnd - 0.1, Math.round(t * 25) / 25));
        onUpdateCutLive(drag.cutId, clamped, drag.origEnd);
        onSeek(clamped, false);
      } else if (drag.kind === 'cut-right') {
        const clamped = Math.min(safeDuration, Math.max(drag.origStart + 0.1, Math.round(t * 25) / 25));
        onUpdateCutLive(drag.cutId, drag.origStart, clamped);
        onSeek(clamped, false);
      } else if (drag.kind === 'paint') {
        drag.currentTime = t;
        setPaintPreview({
          start: Math.min(drag.anchorTime, t),
          end: Math.max(drag.anchorTime, t),
        });
      }
    };

    const onPointerUp = () => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;

      if (drag.kind === 'cut-left' || drag.kind === 'cut-right') {
        onCommitCutDrag();
      } else if (drag.kind === 'paint') {
        const s = Math.min(drag.anchorTime, drag.currentTime);
        const e = Math.max(drag.anchorTime, drag.currentTime);
        setPaintPreview(null);
        if (e - s >= 0.15) {
          onCreateCutRange(Math.round(s * 25) / 25, Math.round(e * 25) / 25);
        }
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [clientXToTime, safeDuration, onSeek, onUpdateCutLive, onCommitCutDrag, onCreateCutRange]);

  // Visible ruler ticks
  const rulerTicks = useMemo(() => {
    const step = pickRulerStep(pxPerSec);
    const startSec = Math.max(0, Math.floor((scrollLeft - 80) / pxPerSec / step) * step);
    const endSec = Math.min(safeDuration, Math.ceil((scrollLeft + viewportWidth + 80) / pxPerSec / step) * step);
    const ticks: { time: number; x: number }[] = [];
    for (let t = startSec; t <= endSec; t += step) {
      ticks.push({ time: t, x: t * pxPerSec });
    }
    return ticks;
  }, [pxPerSec, scrollLeft, viewportWidth, safeDuration]);

  // Virtualized filmstrip tiles
  const visibleThumbs = useMemo(() => {
    if (!showFilmstrip || !filmstrip || filmstrip.frames.length === 0) return [];
    const slotW = 104;
    const totalSlots = Math.max(1, Math.ceil(trackWidth / slotW));
    const firstSlot = Math.max(0, Math.floor((scrollLeft - slotW) / slotW));
    const lastSlot = Math.min(totalSlots - 1, Math.ceil((scrollLeft + viewportWidth + slotW) / slotW));

    const items: { key: number; left: number; width: number; url: string }[] = [];
    const frames = filmstrip.frames;

    for (let s = firstSlot; s <= lastSlot; s++) {
      const left = s * slotW;
      const width = Math.min(slotW, trackWidth - left);
      const midTime = ((left + width / 2) / trackWidth) * safeDuration;
      const frameIdx = Math.min(
        frames.length - 1,
        Math.max(0, Math.round(midTime / filmstrip.intervalSeconds - 0.5)),
      );
      items.push({
        key: s,
        left,
        width,
        url: frames[frameIdx].url,
      });
    }
    return items;
  }, [showFilmstrip, filmstrip, trackWidth, scrollLeft, viewportWidth, safeDuration]);

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const t = clientXToTime(e.clientX);

    if (e.shiftKey) {
      dragRef.current = { kind: 'paint', anchorTime: t, currentTime: t };
      setPaintPreview({ start: t, end: t });
      return;
    }

    dragRef.current = { kind: 'scrub' };
    onSeek(t, false);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.25 : 0.8;
      setZoom((z) => Math.max(1, Math.min(24, Math.round(z * factor * 100) / 100)));
    }
  };

  const firstKept = keptSegments[0];
  const lastKept = keptSegments[keptSegments.length - 1];
  const hasMarks = markIn !== null || markOut !== null;
  const markRange =
    markIn !== null && markOut !== null
      ? { start: Math.min(markIn, markOut), end: Math.max(markIn, markOut) }
      : null;

  return (
    <section className="timeline">
      <div className="timeline__toolbar">
        <div className="timeline__toolbar-left">
          <span className="timeline__heading">Timeline</span>
          <span className="timeline__hint">
            Drag cut edges to trim · <code>Shift+Drag</code> to paint new cut · Double-click cut to preview
          </span>
        </div>

        <div className="timeline__toolbar-center">
          <button
            type="button"
            className={`timeline__chip ${markIn !== null ? 'is-set' : ''}`}
            onClick={() => onSetMarkIn(currentTime)}
            title="Mark cut In point at playhead ([)"
          >
            In [{markIn !== null ? ` ${formatTimecode(markIn, 1)}` : ''}
          </button>
          <button
            type="button"
            className={`timeline__chip ${markOut !== null ? 'is-set' : ''}`}
            onClick={() => onSetMarkOut(currentTime)}
            title="Mark cut Out point at playhead (])"
          >
            Out ]{markOut !== null ? ` ${formatTimecode(markOut, 1)}` : ''}
          </button>
          {markRange && markRange.end - markRange.start >= 0.1 && (
            <button
              type="button"
              className="timeline__chip timeline__chip--cut"
              onClick={() => {
                onCreateCutRange(markRange.start, markRange.end);
                onSetMarkIn(null);
                onSetMarkOut(null);
              }}
            >
              <Scissors size={12} />
              <span>Cut {formatTimecode(markRange.end - markRange.start, 1)}</span>
            </button>
          )}
          {hasMarks && (
            <button
              type="button"
              className="timeline__icon-btn"
              onClick={() => {
                onSetMarkIn(null);
                onSetMarkOut(null);
              }}
              title="Clear In/Out marks"
            >
              <X size={13} />
            </button>
          )}
        </div>

        <div className="timeline__toolbar-right">
          <button
            type="button"
            className={`timeline__icon-btn ${showFilmstrip ? 'is-active' : ''}`}
            onClick={() => setShowFilmstrip((v) => !v)}
            title="Toggle filmstrip thumbnails"
          >
            <Film size={14} />
          </button>
          <button
            type="button"
            className={`timeline__icon-btn ${showWaveform ? 'is-active' : ''}`}
            onClick={() => setShowWaveform((v) => !v)}
            title="Toggle audio waveform"
          >
            <Activity size={14} />
          </button>

          <div className="timeline__zoom">
            <button
              type="button"
              className="timeline__icon-btn"
              onClick={() => setZoom((z) => Math.max(1, Math.round((z / 1.5) * 100) / 100))}
              title="Zoom out"
            >
              <ZoomOut size={14} />
            </button>
            <input
              type="range"
              min={1}
              max={24}
              step={0.25}
              value={zoom}
              onChange={(e) => setZoom(Number.parseFloat(e.target.value))}
              aria-label="Timeline zoom"
            />
            <button
              type="button"
              className="timeline__icon-btn"
              onClick={() => setZoom((z) => Math.min(24, Math.round(z * 1.5 * 100) / 100))}
              title="Zoom in"
            >
              <ZoomIn size={14} />
            </button>
            <button
              type="button"
              className="timeline__icon-btn"
              onClick={() => {
                setZoom(1);
                if (scrollRef.current) scrollRef.current.scrollLeft = 0;
              }}
              title="Fit full video"
            >
              <Maximize2 size={13} />
            </button>
          </div>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="timeline__scroll"
        onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}
        onWheel={handleWheel}
      >
        <div
          ref={trackRef}
          className="timeline__track"
          style={{ width: `${trackWidth}px` }}
          onPointerDown={handleTrackPointerDown}
        >
          {/* Ruler */}
          <div className="timeline__ruler">
            {rulerTicks.map((tick) => (
              <div
                key={tick.time}
                className="timeline__tick"
                style={{ left: `${tick.x}px` }}
              >
                <span>{formatTimecode(tick.time, 0)}</span>
              </div>
            ))}
          </div>

          {/* Media lanes container */}
          <div className="timeline__lanes">
            {/* Filmstrip lane */}
            {showFilmstrip && (
              <div className="timeline__filmstrip">
                {visibleThumbs.map((thumb) => (
                  <img
                    key={thumb.key}
                    src={thumb.url}
                    alt=""
                    draggable={false}
                    loading="lazy"
                    style={{ left: `${thumb.left}px`, width: `${thumb.width}px` }}
                  />
                ))}
                {!filmstrip && (
                  <div className="timeline__lane-placeholder">Generating filmstrip thumbnails...</div>
                )}
              </div>
            )}

            {/* Waveform lane */}
            {showWaveform && (
              <div className="timeline__waveform">
                <canvas
                  ref={waveCanvasRef}
                  className="timeline__waveform-canvas"
                  style={{ left: `${scrollLeft}px`, width: `${viewportWidth}px` }}
                />
                {!waveform && (
                  <div className="timeline__lane-placeholder">Extracting audio waveform...</div>
                )}
              </div>
            )}

            {/* Fade-in / Fade-out visual wedges */}
            {firstKept && settings.fadeInSeconds > 0.05 && (
              <div
                className="timeline__fade timeline__fade--in"
                style={{
                  left: `${timeToPx(firstKept.start)}px`,
                  width: `${Math.max(4, timeToPx(Math.min(settings.fadeInSeconds, firstKept.end - firstKept.start)))}px`,
                }}
                title={`Fade in from black (${settings.fadeInSeconds}s)`}
              >
                <span>IN</span>
              </div>
            )}

            {lastKept && settings.fadeOutSeconds > 0.05 && (
              <div
                className="timeline__fade timeline__fade--out"
                style={{
                  left: `${timeToPx(Math.max(lastKept.start, lastKept.end - settings.fadeOutSeconds))}px`,
                  width: `${Math.max(4, timeToPx(Math.min(settings.fadeOutSeconds, lastKept.end - lastKept.start)))}px`,
                }}
                title={`Fade out to black (${settings.fadeOutSeconds}s)`}
              >
                <span>OUT</span>
              </div>
            )}

            {/* Cut region overlays */}
            {cuts.map((cut) => {
              const left = timeToPx(cut.start);
              const width = Math.max(6, timeToPx(cut.end - cut.start));
              const isSelected = cut.id === selectedCutId;

              return (
                <div
                  key={cut.id}
                  className={`timeline__cut ${isSelected ? 'is-selected' : ''} ${
                    !cut.enabled ? 'is-disabled' : ''
                  }`}
                  style={{ left: `${left}px`, width: `${width}px` }}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    onSelectCut(cut.id);
                    const t = clientXToTime(e.clientX);
                    dragRef.current = { kind: 'scrub' };
                    onSeek(t, false);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onPreviewTransition(cut);
                  }}
                  title={`${cut.label || cut.category} (${formatTimecode(cut.start, 1)} – ${formatTimecode(cut.end, 1)})`}
                >
                  <div
                    className="timeline__handle timeline__handle--left"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onSelectCut(cut.id);
                      dragRef.current = {
                        kind: 'cut-left',
                        cutId: cut.id,
                        origStart: cut.start,
                        origEnd: cut.end,
                      };
                    }}
                    title="Drag to adjust cut start"
                  />

                  {width > 42 && (
                    <div className="timeline__cut-pill">
                      <span>{cut.label || cut.category}</span>
                    </div>
                  )}

                  <div
                    className="timeline__handle timeline__handle--right"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onSelectCut(cut.id);
                      dragRef.current = {
                        kind: 'cut-right',
                        cutId: cut.id,
                        origStart: cut.start,
                        origEnd: cut.end,
                      };
                    }}
                    title="Drag to adjust cut end"
                  />
                </div>
              );
            })}

            {/* Mark In/Out selection */}
            {markRange && (
              <div
                className="timeline__mark-range"
                style={{
                  left: `${timeToPx(markRange.start)}px`,
                  width: `${Math.max(2, timeToPx(markRange.end - markRange.start))}px`,
                }}
              />
            )}

            {/* Shift+Drag paint preview */}
            {paintPreview && (
              <div
                className="timeline__paint-preview"
                style={{
                  left: `${timeToPx(paintPreview.start)}px`,
                  width: `${Math.max(2, timeToPx(paintPreview.end - paintPreview.start))}px`,
                }}
              />
            )}
          </div>

          {/* Playhead */}
          <div className="timeline__playhead" style={{ left: `${timeToPx(currentTime)}px` }}>
            <div className="timeline__playhead-head" />
          </div>
        </div>
      </div>
    </section>
  );
}
