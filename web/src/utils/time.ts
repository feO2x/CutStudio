import type { CutItem, TimeRange } from '../types';

export const CATEGORY_META: Record<string, { label: string; color: string }> = {
  intro: { label: 'Intro', color: '#a855f7' },
  outro: { label: 'Outro', color: '#8b5cf6' },
  mistake: { label: 'Retake / Mistake', color: '#ef4444' },
  technical: { label: 'Technical', color: '#f97316' },
  'off-topic': { label: 'Interruption', color: '#ec4899' },
  pause: { label: 'Long Pause', color: '#eab308' },
  filler: { label: 'Filler', color: '#06b6d4' },
  custom: { label: 'Custom', color: '#64748b' },
};

export function formatTimecode(seconds: number, decimals = 1): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalWhole = Math.floor(safe);
  const hours = Math.floor(totalWhole / 3600);
  const minutes = Math.floor((totalWhole % 3600) / 60);
  const secs = totalWhole % 60;
  const frac = safe - totalWhole;

  const base =
    hours > 0
      ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
      : `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

  if (decimals <= 0) return base;
  const scale = 10 ** decimals;
  const roundedFrac = Math.floor(frac * scale);
  return `${base}.${String(roundedFrac).padStart(decimals, '0')}`;
}

export function parseTimecode(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const val = Number.parseFloat(trimmed);
    return Number.isFinite(val) ? val : null;
  }

  const parts = trimmed.split(':').map((p) => Number.parseFloat(p));
  if (parts.some((p) => !Number.isFinite(p) || p < 0)) return null;

  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function computeKeptSegments(totalDuration: number, cuts: CutItem[]): TimeRange[] {
  if (totalDuration <= 0) return [];

  const active = cuts
    .filter((c) => c.enabled)
    .map((c) => ({
      start: Math.max(0, Math.min(totalDuration, c.start)),
      end: Math.max(0, Math.min(totalDuration, c.end)),
    }))
    .filter((c) => c.end > c.start + 0.02)
    .sort((a, b) => a.start - b.start);

  const merged: TimeRange[] = [];
  for (const cut of active) {
    const last = merged[merged.length - 1];
    if (!last || cut.start > last.end + 0.02) {
      merged.push({ ...cut });
    } else {
      last.end = Math.max(last.end, cut.end);
    }
  }

  const kept: TimeRange[] = [];
  let cursor = 0;
  for (const cut of merged) {
    if (cut.start - cursor >= 0.04) {
      kept.push({ start: cursor, end: cut.start });
    }
    cursor = Math.max(cursor, cut.end);
  }
  if (totalDuration - cursor >= 0.04) {
    kept.push({ start: cursor, end: totalDuration });
  }
  return kept;
}

export function getTotalEditedDuration(keptSegments: TimeRange[]): number {
  return keptSegments.reduce((acc, s) => acc + Math.max(0, s.end - s.start), 0);
}

export function sourceToEditedTime(sourceTime: number, keptSegments: TimeRange[]): number {
  let acc = 0;
  for (const seg of keptSegments) {
    if (sourceTime < seg.start) {
      return acc;
    }
    if (sourceTime <= seg.end) {
      return acc + (sourceTime - seg.start);
    }
    acc += seg.end - seg.start;
  }
  return acc;
}

export function findEnabledCutAt(time: number, cuts: CutItem[]): CutItem | undefined {
  return cuts.find((c) => c.enabled && time >= c.start && time < c.end - 0.01);
}

export function computeFadeBlackOpacity(
  sourceTime: number,
  keptSegments: TimeRange[],
  fadeInSeconds: number,
  fadeOutSeconds: number,
): number {
  if (keptSegments.length === 0) return 0;

  const totalEdited = getTotalEditedDuration(keptSegments);
  if (totalEdited <= 0) return 0;

  const first = keptSegments[0];
  const last = keptSegments[keptSegments.length - 1];

  if (sourceTime < first.start) return 1;
  if (sourceTime > last.end) return 1;

  const editedTime = sourceToEditedTime(sourceTime, keptSegments);
  const safeIn = Math.min(Math.max(0, fadeInSeconds), totalEdited / 2);
  const safeOut = Math.min(Math.max(0, fadeOutSeconds), totalEdited / 2);

  let opacity = 0;
  if (safeIn > 0.01 && editedTime < safeIn) {
    opacity = Math.max(opacity, 1 - editedTime / safeIn);
  }
  if (safeOut > 0.01 && totalEdited - editedTime < safeOut) {
    opacity = Math.max(opacity, 1 - (totalEdited - editedTime) / safeOut);
  }
  return Math.max(0, Math.min(1, opacity));
}

export function createCutId(): string {
  return `cut-${Math.random().toString(36).slice(2, 8)}`;
}
