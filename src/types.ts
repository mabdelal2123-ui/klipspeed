export interface VideoMeta {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

export interface VideoSessionData {
  videoId: string;
  name: string;
  videoUrl: string;
  audioUrl: string;
  meta: VideoMeta;
  waveformPeaks: number[];
}

export type CommentaryMode = "commentary" | "captions" | "hybrid";
export type MaleVoiceName = "Fenrir" | "Charon" | "Puck";

export interface OnScreenCaption {
  startSec: number;
  endSec: number;
  text: string;
}

export interface VoiceoverCue {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  style: "hype" | "commentator" | "whisper" | "shocked";
  sourceType: "commentary" | "caption";
  audioUrl?: string;
  actualDurationSec?: number;
}

export interface VideoAnalysisResult {
  shortsTitle: string;
  summary: string;
  contentMood: string;
  detectedOldWatermark: string;
  onScreenCaptions: OnScreenCaption[];
  voiceoverCues: VoiceoverCue[];
}

export interface WatermarkConfig {
  enabled: boolean;
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  maskMode: "delogo" | "pill";
  newHandle: string;
  fontStyle: "sans" | "mono";
  fontSizePct: number;
  opacity: number;
}

export interface RenderResult {
  downloadUrl: string;
  previewUrl: string;
  filename: string;
  sizeBytes: number;
}

export interface RenderProgressState {
  jobId: string;
  status: "running" | "completed" | "failed";
  stageLabel?: string;
  progressPct: number;
  encodedSec: number;
  totalSec: number;
  etaSec: number;
  speed: string;
  result?: RenderResult;
  error?: string;
}
