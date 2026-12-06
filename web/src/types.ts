export type CutCategory =
  | 'intro'
  | 'outro'
  | 'mistake'
  | 'technical'
  | 'off-topic'
  | 'pause'
  | 'filler'
  | 'custom';

export interface VideoMetadata {
  duration: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  audioCodec: string;
  bitrate: number;
  audioBitrate: number;
  sampleRate: number;
  channels: number;
  colorSpace: string;
}

export interface ExportedFileInfo {
  fileName: string;
  sizeBytes: number;
  lastModifiedUtc: string;
  streamUrl: string;
  downloadUrl: string;
}

export interface VideoSummary {
  id: string;
  fileName: string;
  sizeBytes: number;
  lastModifiedUtc: string;
  metadata: VideoMetadata | null;
  hasTranscript: boolean;
  hasWaveform: boolean;
  hasFilmstrip: boolean;
  hasCuts: boolean;
  enabledCutCount: number;
  totalCutCount: number;
  estimatedEditedDuration: number;
  exports: ExportedFileInfo[];
}

export interface CutItem {
  id: string;
  start: number;
  end: number;
  enabled: boolean;
  category: CutCategory | string;
  label: string;
  reason: string;
  source: 'ai' | 'user' | string;
}

export interface EditSettings {
  fadeInSeconds: number;
  fadeOutSeconds: number;
  fadeAudio: boolean;
  cutAudioFadeMs: number;
  normalizeAudio: boolean;
  encoder: 'libx264' | 'h264_videotoolbox' | string;
  crf: number;
}

export interface ProjectCuts {
  version: number;
  videoFileName: string;
  updatedAtUtc: string;
  summary: string;
  settings: EditSettings;
  cuts: CutItem[];
}

export interface TranscriptWord {
  start: number;
  end: number;
  text: string;
  probability: number;
}

export interface TranscriptSegment {
  id: number;
  start: number;
  end: number;
  text: string;
  words: TranscriptWord[];
}

export interface TranscriptDocument {
  language: string;
  model: string;
  generatedAtUtc: string;
  segments: TranscriptSegment[];
}

export interface WaveformDocument {
  duration: number;
  samplesPerSecond: number;
  maxPeakDb: number;
  meanVolumeDb: number;
  peaks: number[];
}

export interface FilmstripFrame {
  index: number;
  time: number;
  url: string;
}

export interface FilmstripManifest {
  duration: number;
  intervalSeconds: number;
  thumbWidth: number;
  thumbHeight: number;
  count: number;
  frames: FilmstripFrame[];
}

export interface JobSnapshot {
  jobId: string;
  videoId: string;
  kind: 'prepare' | 'transcribe' | 'export' | string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  percent: number;
  stage: string;
  message: string | null;
  error: string | null;
  outputFileName: string | null;
  outputPath: string | null;
  startedAtUtc: string;
  completedAtUtc: string | null;
  logTail: string[];
}

export interface VideoDetailResponse {
  video: VideoSummary;
  cuts: ProjectCuts;
  jobs: JobSnapshot[];
}

export interface HealthResponse {
  ok: boolean;
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  whisperAvailable: boolean;
  whisperModelPath: string | null;
  videoDirectory: string;
  exportsDirectory: string;
  workDirectory: string;
}

export interface TimeRange {
  start: number;
  end: number;
}

export type PlaybackMode = 'preview' | 'original';
