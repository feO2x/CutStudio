import type {
  EditSettings,
  FilmstripManifest,
  HealthResponse,
  JobSnapshot,
  ProjectCuts,
  TranscriptDocument,
  VideoDetailResponse,
  VideoSummary,
  WaveformDocument,
} from './types';

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep status text
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export const api = {
  getHealth: () => fetchJson<HealthResponse>('/api/health'),

  listVideos: () => fetchJson<VideoSummary[]>('/api/videos'),

  getVideo: (id: string) => fetchJson<VideoDetailResponse>(`/api/videos/${encodeURIComponent(id)}`),

  saveCuts: (id: string, cuts: ProjectCuts) =>
    fetchJson<ProjectCuts>(`/api/videos/${encodeURIComponent(id)}/cuts`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cuts),
    }),

  getTranscript: async (id: string): Promise<TranscriptDocument | null> => {
    const res = await fetch(`/api/videos/${encodeURIComponent(id)}/transcript`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Failed to load transcript (${res.status})`);
    return (await res.json()) as TranscriptDocument;
  },

  getWaveform: (id: string) =>
    fetchJson<WaveformDocument>(`/api/videos/${encodeURIComponent(id)}/waveform`),

  getFilmstrip: (id: string) =>
    fetchJson<FilmstripManifest>(`/api/videos/${encodeURIComponent(id)}/filmstrip`),

  startPrepare: (id: string) =>
    fetchJson<JobSnapshot>(`/api/videos/${encodeURIComponent(id)}/prepare`, {
      method: 'POST',
    }),

  startTranscribe: (id: string, language: string, force = false) =>
    fetchJson<JobSnapshot>(`/api/videos/${encodeURIComponent(id)}/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language, force }),
    }),

  startExport: (id: string, outputFileName?: string, settingsOverride?: EditSettings) =>
    fetchJson<JobSnapshot>(`/api/videos/${encodeURIComponent(id)}/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ outputFileName, settingsOverride }),
    }),

  streamUrl: (id: string) => `/api/videos/${encodeURIComponent(id)}/stream`,

  subscribeJob: (
    jobId: string,
    onUpdate: (snapshot: JobSnapshot) => void,
    onError?: (err: Error) => void,
  ): (() => void) => {
    const es = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/events`);
    es.onmessage = (ev) => {
      try {
        const snap = JSON.parse(ev.data) as JobSnapshot;
        onUpdate(snap);
        if (snap.status === 'completed' || snap.status === 'failed') {
          es.close();
        }
      } catch (err) {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    };
    es.onerror = () => {
      es.close();
    };
    return () => es.close();
  },
};
