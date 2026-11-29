import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  Film,
  Headphones,
  Link2,
  Loader2,
  Pause,
  Play,
  Upload,
} from "lucide-react";
import type {
  VideoSessionData,
  VoiceoverCue,
  WatermarkConfig,
} from "../types.ts";
import { apiUrl } from "../lib/api.ts";

interface VideoStageProps {
  session: VideoSessionData | null;
  isLoadingVideo: boolean;
  loadingLabel?: string;
  onUploadVideo: (file: File) => void;
  onDownloadYouTube: (url: string, cookiesText: string) => void;
  youtubeUrl: string;
  onChangeYoutubeUrl: (url: string) => void;
  cookiesText: string;
  onChangeCookiesText: (cookies: string) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  currentTime: number;
  onSeek: (timeSec: number) => void;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  abCompareOriginal: boolean;
  onToggleAbCompare: () => void;
  voiceoverCues: VoiceoverCue[];
  enableVoiceover: boolean;
  watermark: WatermarkConfig;
  showMaskGuide: boolean;
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const tenths = Math.floor((sec % 1) * 10);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
}

export function VideoStage({
  session,
  isLoadingVideo,
  loadingLabel,
  onUploadVideo,
  onDownloadYouTube,
  youtubeUrl,
  onChangeYoutubeUrl,
  cookiesText,
  onChangeCookiesText,
  isPlaying,
  onTogglePlay,
  currentTime,
  onSeek,
  videoRef,
  abCompareOriginal,
  onToggleAbCompare,
  voiceoverCues,
  enableVoiceover,
  watermark,
  showMaskGuide,
}: VideoStageProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cookiesFileInputRef = useRef<HTMLInputElement>(null);
  const [showCookiesBox, setShowCookiesBox] = useState<boolean>(true);
  const duration = session?.meta.durationSec || 0;

  const activeVoiceover = enableVoiceover
    ? voiceoverCues.find((cue) => {
        const dur = cue.actualDurationSec || Math.max(1.5, cue.endSec - cue.startSec);
        return currentTime >= cue.startSec && currentTime <= cue.startSec + dur;
      })
    : undefined;

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = true;
    }
  }, [videoRef, session?.videoUrl]);

  const handleTimelineClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(ratio * duration);
  };

  const handleYouTubeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!youtubeUrl.trim() || isLoadingVideo) return;
    onDownloadYouTube(youtubeUrl.trim(), cookiesText);
  };

  const handleLoadCookiesFile = async (file: File) => {
    try {
      const text = await file.text();
      onChangeCookiesText(text);
      setShowCookiesBox(true);
    } catch {
      // ignore file read error
    }
  };

  const aspectRatio = "3 / 4";

  const hasCookies = cookiesText.trim().length > 0;

  return (
    <section className="flex flex-col gap-4 min-w-0">
      {/* Source Input Card: YouTube Link + Cookies + Local Upload */}
      <div className="p-4 rounded-xl bg-[#13161D] border border-white/[0.08] flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Film className="w-4 h-4 text-slate-400 shrink-0" />
            <span className="text-sm font-medium text-white truncate max-w-[240px]">
              {session ? session.name : "Import YouTube Short"}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept="video/mp4,video/quicktime,video/webm"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onUploadVideo(f);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isLoadingVideo}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] disabled:opacity-50 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Upload File</span>
            </button>
          </div>
        </div>

        {/* YouTube URL Form */}
        <form onSubmit={handleYouTubeSubmit} className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Link2 className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="url"
              value={youtubeUrl}
              onChange={(e) => onChangeYoutubeUrl(e.target.value)}
              placeholder="Paste YouTube Shorts link (https://youtube.com/shorts/...)"
              disabled={isLoadingVideo}
              className="w-full pl-8 pr-3 py-2 rounded-lg bg-[#0B0D11] border border-white/[0.1] focus:border-rose-500/70 focus:outline-none text-xs text-white placeholder:text-slate-500 disabled:opacity-50"
            />
          </div>
          <button
            type="submit"
            disabled={isLoadingVideo || !youtubeUrl.trim()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isLoadingVideo ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Downloading...</span>
              </>
            ) : (
              <>
                <Download className="w-3.5 h-3.5" />
                <span>Download</span>
              </>
            )}
          </button>
        </form>

        {/* Netscape cookies.txt Box */}
        <div className="flex flex-col gap-2 pt-1 border-t border-white/[0.06]">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowCookiesBox((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-white transition-colors cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-slate-400" />
              <span>cookies.txt (YouTube Auth)</span>
              <span className="text-[11px] text-slate-400">
                · {hasCookies ? "Loaded" : "Optional"}
              </span>
              {showCookiesBox ? (
                <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              )}
            </button>

            <div className="flex items-center gap-2">
              <input
                ref={cookiesFileInputRef}
                type="file"
                accept=".txt,text/plain"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleLoadCookiesFile(f);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => cookiesFileInputRef.current?.click()}
                className="text-[11px] text-slate-400 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
              >
                Load .txt
              </button>
              {hasCookies && (
                <button
                  type="button"
                  onClick={() => onChangeCookiesText("")}
                  className="text-[11px] text-rose-400 hover:text-rose-300 transition-colors whitespace-nowrap cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {showCookiesBox && (
            <textarea
              value={cookiesText}
              onChange={(e) => onChangeCookiesText(e.target.value)}
              rows={3}
              spellCheck={false}
              placeholder={"# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t..."}
              className="w-full px-3 py-2 rounded-lg bg-[#0B0D11] border border-white/[0.08] focus:border-rose-500/60 focus:outline-none text-[11px] font-mono text-slate-200 placeholder:text-slate-600 resize-y leading-relaxed"
            />
          )}
        </div>
      </div>

      {/* Vertical Preview Player */}
      <div className="rounded-xl bg-[#13161D] border border-white/[0.08] p-4 flex flex-col items-center gap-4">
        <div
          className="relative w-full max-w-[360px] max-h-[520px] bg-black rounded-lg overflow-hidden border border-white/[0.08] shadow-2xl"
          style={{ aspectRatio }}
        >
          {session ? (
            <>
              <video
                ref={videoRef}
                src={apiUrl(session.videoUrl)}
                playsInline
                muted
                onClick={onTogglePlay}
                className="w-full h-full object-cover cursor-pointer"
              />

              {/* Transparent Watermark Overlay Preview */}
              {watermark.enabled && (
                <div
                  style={{
                    left: `${watermark.xPct}%`,
                    top: `${watermark.yPct}%`,
                    width: `${watermark.wPct}%`,
                    height: `${watermark.hPct}%`,
                  }}
                  className={`absolute pointer-events-none flex items-center justify-center backdrop-blur-[10px] ${
                    showMaskGuide ? "ring-2 ring-rose-500" : ""
                  }`}
                >
                  <span
                    style={{
                      opacity: watermark.opacity,
                      fontSize: `clamp(11px, ${watermark.fontSizePct * 0.42}vw, 18px)`,
                      textShadow:
                        "0 2px 4px rgba(0,0,0,0.95), -1px -1px 0 rgba(0,0,0,0.95), 1px -1px 0 rgba(0,0,0,0.95), -1px 1px 0 rgba(0,0,0,0.95), 1px 1px 0 rgba(0,0,0,0.95)",
                    }}
                    className={`text-white font-bold tracking-tight whitespace-nowrap ${
                      watermark.fontStyle === "mono" ? "font-mono" : "font-sans"
                    }`}
                  >
                    {watermark.newHandle || "@KLIPSPEED"}
                  </span>
                </div>
              )}

              {activeVoiceover && (
                <div className="absolute inset-x-4 top-4 pointer-events-none flex justify-center">
                  <div className="px-3 py-1.5 rounded-lg bg-black/75 border border-white/15 text-center max-w-[90%]">
                    <p className="text-[11px] font-medium text-rose-300 leading-snug">
                      {activeVoiceover.text}
                    </p>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center gap-3">
              {isLoadingVideo ? (
                <Loader2 className="w-8 h-8 text-rose-400 animate-spin" />
              ) : (
                <Film className="w-8 h-8 text-slate-500" />
              )}
              <div className="flex flex-col gap-1 max-w-[240px]">
                <p className="text-sm font-medium text-slate-200">
                  {isLoadingVideo
                    ? loadingLabel || "Downloading video via yt-dlp..."
                    : "No Video Loaded"}
                </p>
                {!isLoadingVideo && (
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Paste a YouTube Shorts link above with your cookies.txt, or upload an MP4 file.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Transport & A/B Compare */}
        <div className="w-full flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onTogglePlay}
              disabled={!session}
              aria-label={isPlaying ? "Pause video" : "Play video"}
              className="w-9 h-9 rounded-lg bg-white text-slate-950 hover:bg-slate-200 disabled:opacity-40 flex items-center justify-center transition-colors cursor-pointer"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>

            <div className="text-xs font-mono tabular-nums text-slate-300">
              <span>{formatTime(currentTime)}</span>
              <span className="text-slate-500 mx-1">/</span>
              <span className="text-slate-400">{formatTime(duration)}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={onToggleAbCompare}
            disabled={!session}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 ${
              abCompareOriginal
                ? "bg-amber-500/15 border-amber-500/40 text-amber-300"
                : "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
            }`}
          >
            <Headphones className="w-3.5 h-3.5" />
            <span>{abCompareOriginal ? "Preview: Original Audio" : "Preview: With Voiceover"}</span>
          </button>
        </div>

        {/* Compact Timeline Scrubber with Voiceover Cue Markers */}
        <div
          onClick={handleTimelineClick}
          className="relative w-full h-10 rounded-lg bg-[#0B0D11] border border-white/[0.07] p-2 flex flex-col justify-between cursor-pointer select-none overflow-hidden"
        >
          <div
            style={{
              left: `${duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0}%`,
            }}
            className="absolute inset-y-0 w-0.5 bg-rose-500 z-20 pointer-events-none"
          />

          <div className="h-5 flex items-end gap-[2px] opacity-80">
            {(session?.waveformPeaks || Array(80).fill(0.15)).map((peak, i) => (
              <div
                key={i}
                style={{ height: `${Math.max(12, Math.round(peak * 100))}%` }}
                className="flex-1 bg-slate-500/75 rounded-t-[1px]"
              />
            ))}
          </div>

          <div className="h-1.5 relative w-full bg-white/[0.05] rounded overflow-hidden">
            {duration > 0 &&
              enableVoiceover &&
              voiceoverCues.map((cue) => {
                const dur = cue.actualDurationSec || Math.max(1.5, cue.endSec - cue.startSec);
                const leftPct = (cue.startSec / duration) * 100;
                const widthPct = Math.max(1.5, (dur / duration) * 100);
                return (
                  <div
                    key={cue.id}
                    style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    className="absolute inset-y-0 bg-emerald-400/85 rounded-sm"
                  />
                );
              })}
          </div>
        </div>
      </div>
    </section>
  );
}
