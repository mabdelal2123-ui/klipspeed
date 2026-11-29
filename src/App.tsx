import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  Loader2,
  Mic,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { TopBar } from "./components/TopBar.tsx";
import { VideoStage } from "./components/VideoStage.tsx";
import { apiUrl } from "./lib/api.ts";
import { StudioAudioEngine } from "./lib/audioPreview.ts";
import type {
  RenderProgressState,
  RenderResult,
  VideoAnalysisResult,
  VideoSessionData,
  VoiceoverCue,
  WatermarkConfig,
} from "./types.ts";

// Exact pixel-verified position over @DEAGZZZSHORTS with ZERO dark box
const DEFAULT_WATERMARK: WatermarkConfig = {
  enabled: true,
  xPct: 33.1,
  yPct: 82.8,
  wPct: 33.9,
  hPct: 4.2,
  maskMode: "delogo",
  newHandle: "@KLIPSPEED",
  fontStyle: "sans",
  fontSizePct: 2.35,
  opacity: 0.98,
};

function formatEta(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export default function App() {
  const [session, setSession] = useState<VideoSessionData | null>(null);
  const [youtubeUrl, setYoutubeUrl] = useState<string>("");
  const [cookiesText, setCookiesText] = useState<string>("");

  // Audio mix settings (original video audio stays intact, gently ducked under voiceover)
  const [originalAudioVolume, setOriginalAudioVolume] = useState<number>(0.85);

  // Voiceover settings (Male stable voice: Fenrir, free gemini-3.8-flash-lite-tts)
  const [enableVoiceover, setEnableVoiceover] = useState<boolean>(true);
  const [voiceoverVolume, setVoiceoverVolume] = useState<number>(1.5);
  const [voiceoverCues, setVoiceoverCues] = useState<VoiceoverCue[]>([]);

  // Watermark settings
  const [watermark, setWatermark] = useState<WatermarkConfig>(DEFAULT_WATERMARK);
  const [showAdvancedWatermark, setShowAdvancedWatermark] = useState<boolean>(false);
  const [showMaskGuide, setShowMaskGuide] = useState<boolean>(false);

  // Analysis & Title
  const [analysis, setAnalysis] = useState<VideoAnalysisResult | null>(null);
  const [shortsTitle, setShortsTitle] = useState<string>("");
  const [copiedTitle, setCopiedTitle] = useState<boolean>(false);

  // Status & Render State
  const [isLoadingVideo, setIsLoadingVideo] = useState<boolean>(false);
  const [loadingLabel, setLoadingLabel] = useState<string>("");
  const [isAutoRunning, setIsAutoRunning] = useState<boolean>(false);
  const [isRendering, setIsRendering] = useState<boolean>(false);
  const [renderProgress, setRenderProgress] = useState<RenderProgressState | null>(null);
  const [renderResult, setRenderResult] = useState<RenderResult | null>(null);
  const [isDownloading, setIsDownloading] = useState<boolean>(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusToast, setStatusToast] = useState<string | null>(null);

  // Playback State
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [abCompareOriginal, setAbCompareOriginal] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioEngineRef = useRef<StudioAudioEngine | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  if (!audioEngineRef.current) {
    audioEngineRef.current = new StudioAudioEngine();
  }

  // Automatic AI analysis + Male Voiceover generation helper
  const runAutoAnalysisAndVoice = useCallback(
    async (targetSession: VideoSessionData, withVoiceover: boolean) => {
      setIsAutoRunning(true);
      setErrorMsg(null);
      try {
        const res = await fetch(apiUrl(`/api/video/${targetSession.videoId}/analyze`), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ commentaryMode: "hybrid" }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Video analysis failed");
        const result = data.analysis as VideoAnalysisResult;
        setAnalysis(result);
        setShortsTitle(result.shortsTitle || "");

        let finalCues = result.voiceoverCues || [];
        if (withVoiceover && finalCues.length > 0) {
          const synthRes = await fetch(apiUrl("/api/voiceover/generate"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ voiceName: "Fenrir", cues: finalCues }),
          });
          const synthData = await synthRes.json();
          if (!synthRes.ok) throw new Error(synthData.error || "Voiceover synthesis failed");
          finalCues = synthData.cues as VoiceoverCue[];
          await audioEngineRef.current?.preloadVoiceovers(finalCues);
        }

        setVoiceoverCues(finalCues);
        setStatusToast(
          withVoiceover
            ? "Shorts title & male voiceover synced to your video."
            : "Shorts title generated for your video."
        );
        return { cues: finalCues };
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Auto-analysis failed");
        return null;
      } finally {
        setIsAutoRunning(false);
      }
    },
    []
  );

  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
      }
      audioEngineRef.current?.dispose();
    };
  }, []);

  // Sync Web Audio Engine with Original Audio
  useEffect(() => {
    const engine = audioEngineRef.current;
    if (!engine || !session?.audioUrl) return;
    void engine.loadOriginalAudio(session.audioUrl).catch(() => {});
  }, [session?.audioUrl]);

  useEffect(() => {
    const engine = audioEngineRef.current;
    if (!engine) return;
    engine.originalAudioVolume = originalAudioVolume;
    engine.voiceoverCues = voiceoverCues;
    engine.enableVoiceover = enableVoiceover;
    engine.voiceoverVolume = voiceoverVolume;
    engine.abCompareOriginal = abCompareOriginal;
    void engine.preloadVoiceovers(voiceoverCues);
  }, [originalAudioVolume, voiceoverCues, enableVoiceover, voiceoverVolume, abCompareOriginal]);

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    const onTimeUpdate = () => setCurrentTime(vid.currentTime);
    const onEnded = () => {
      setIsPlaying(false);
      audioEngineRef.current?.stop();
    };
    vid.addEventListener("timeupdate", onTimeUpdate);
    vid.addEventListener("ended", onEnded);
    return () => {
      vid.removeEventListener("timeupdate", onTimeUpdate);
      vid.removeEventListener("ended", onEnded);
    };
  }, [session?.videoId]);

  const handleTogglePlay = () => {
    const vid = videoRef.current;
    const engine = audioEngineRef.current;
    if (!vid || !engine) return;
    if (isPlaying) {
      vid.pause();
      engine.stop();
      setIsPlaying(false);
    } else {
      void vid.play();
      engine.start(vid.currentTime, () => vid.currentTime);
      setIsPlaying(true);
    }
  };

  const handleSeek = (timeSec: number) => {
    const vid = videoRef.current;
    const engine = audioEngineRef.current;
    if (!vid || !engine) return;
    vid.currentTime = timeSec;
    setCurrentTime(timeSec);
    if (isPlaying) {
      engine.start(timeSec, () => vid.currentTime);
    }
  };

  const handleToggleAbCompare = () => {
    const next = !abCompareOriginal;
    setAbCompareOriginal(next);
    if (isPlaying && videoRef.current && audioEngineRef.current) {
      setTimeout(() => {
        if (videoRef.current && audioEngineRef.current) {
          audioEngineRef.current.start(videoRef.current.currentTime, () =>
            videoRef.current ? videoRef.current.currentTime : 0
          );
        }
      }, 100);
    }
  };

  const applyLoadedSession = async (data: VideoSessionData) => {
    setSession(data);
    setAnalysis(null);
    setShortsTitle("");
    setVoiceoverCues([]);
    setCurrentTime(0);
    setIsLoadingVideo(false);
    setLoadingLabel("");
    await runAutoAnalysisAndVoice(data, enableVoiceover);
  };

  // Uploading a local Short automatically prepares video & AI voiceover commentary
  const handleUploadVideo = async (file: File) => {
    setIsLoadingVideo(true);
    setLoadingLabel("Uploading video...");
    setErrorMsg(null);
    setStatusToast(null);
    setRenderResult(null);
    if (isPlaying) {
      videoRef.current?.pause();
      audioEngineRef.current?.stop();
      setIsPlaying(false);
    }
    try {
      const form = new FormData();
      form.append("video", file);
      const res = await fetch(apiUrl("/api/video/upload"), { method: "POST", body: form });
      const data = (await res.json()) as VideoSessionData & { error?: string };
      if (!res.ok) throw new Error(data.error || "Upload failed");
      await applyLoadedSession(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Video upload failed");
      setIsLoadingVideo(false);
      setLoadingLabel("");
    }
  };

  // Downloading a YouTube Short via yt-dlp + optional Netscape cookies.txt
  const handleDownloadYouTube = async (url: string, cookies: string) => {
    setIsLoadingVideo(true);
    setLoadingLabel("Downloading Short via yt-dlp...");
    setErrorMsg(null);
    setStatusToast(null);
    setRenderResult(null);
    if (isPlaying) {
      videoRef.current?.pause();
      audioEngineRef.current?.stop();
      setIsPlaying(false);
    }
    try {
      const res = await fetch(apiUrl("/api/video/youtube"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, cookiesText: cookies }),
      });
      const data = (await res.json()) as VideoSessionData & { error?: string };
      if (!res.ok) throw new Error(data.error || "YouTube download failed");
      await applyLoadedSession(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "YouTube download failed");
      setIsLoadingVideo(false);
      setLoadingLabel("");
    }
  };

  // One-click Auto-Process & Render MP4
  const handleAutoProcessAndExport = async () => {
    if (!session || isRendering || isAutoRunning) return;
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }

    setErrorMsg(null);
    setRenderResult(null);

    let activeCues = voiceoverCues;

    // Step A: Automatically analyze (generates Shorts title + male voiceover if enabled)
    if (!analysis || (enableVoiceover && activeCues.some((c) => !c.audioUrl && c.text.trim()))) {
      const analyzed = await runAutoAnalysisAndVoice(session, enableVoiceover);
      if (analyzed) {
        activeCues = analyzed.cues;
      }
    }

    // Step B: Render final MP4 with real-time countdown
    setIsRendering(true);
    setRenderProgress({
      jobId: "",
      status: "running",
      progressPct: 1,
      encodedSec: 0,
      totalSec: session.meta.durationSec,
      etaSec: Math.max(5, Math.round(session.meta.durationSec * 0.65)),
      speed: "1.0x",
    });

    try {
      const res = await fetch(apiUrl("/api/render"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoId: session.videoId,
          originalAudioVolume,
          voiceoverCues: activeCues,
          voiceoverVolume,
          enableVoiceover,
          watermark,
        }),
      });
      const initData = await res.json();
      if (!res.ok || !initData.jobId) {
        throw new Error(initData.error || "Failed to start MP4 render");
      }

      const jobId = String(initData.jobId);
      pollTimerRef.current = window.setInterval(async () => {
        try {
          const stRes = await fetch(apiUrl(`/api/render/${jobId}/status`));
          const stData = (await stRes.json()) as RenderProgressState;
          if (!stRes.ok) return;

          setRenderProgress(stData);

          if (stData.status === "completed" && stData.result) {
            if (pollTimerRef.current !== null) {
              window.clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }
            setIsRendering(false);
            setRenderResult(stData.result);
            setStatusToast("Your remastered Short is ready to watch and download.");
          } else if (stData.status === "failed") {
            if (pollTimerRef.current !== null) {
              window.clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }
            setIsRendering(false);
            setErrorMsg(stData.error || "Export render failed.");
          }
        } catch {
          // ignore transient poll hiccup
        }
      }, 450);
    } catch (err) {
      setIsRendering(false);
      setRenderProgress(null);
      setErrorMsg(err instanceof Error ? err.message : "Export render failed");
    }
  };

  const handleReliableDownload = async () => {
    if (!renderResult || isDownloading) return;
    setIsDownloading(true);
    setErrorMsg(null);
    try {
      const CHUNK_SIZE = 8 * 1024 * 1024;
      const url = apiUrl(
        `${renderResult.downloadUrl}?name=${encodeURIComponent(renderResult.filename)}`
      );
      let blob: Blob;

      const extractErrorMessage = async (res: Response): Promise<string> => {
        try {
          const ct = res.headers.get("content-type") || "";
          if (ct.includes("application/json")) {
            const j = (await res.json()) as { error?: string };
            if (j.error) return j.error;
          }
        } catch {
          // ignore parse error
        }
        return `Download failed (${res.status})`;
      };

      if (renderResult.sizeBytes > CHUNK_SIZE) {
        const chunks: Blob[] = [];
        let start = 0;
        let totalSize = renderResult.sizeBytes;
        while (start < totalSize) {
          const end = Math.min(totalSize - 1, start + CHUNK_SIZE - 1);
          const res = await fetch(url, {
            headers: { Range: `bytes=${start}-${end}` },
          });
          if (!res.ok) {
            throw new Error(await extractErrorMessage(res));
          }
          if (res.status === 200) {
            chunks.length = 0;
            chunks.push(await res.blob());
            break;
          }
          const contentRange = res.headers.get("Content-Range");
          const totalMatch = contentRange?.match(/\/(\d+)$/);
          if (totalMatch) {
            totalSize = Number(totalMatch[1]);
          }
          const chunkBlob = await res.blob();
          if (chunkBlob.size === 0) {
            throw new Error("Download interrupted while reading video chunk.");
          }
          chunks.push(chunkBlob);
          start += chunkBlob.size;
        }
        blob = new Blob(chunks, { type: "video/mp4" });
      } else {
        const res = await fetch(url);
        if (!res.ok) {
          throw new Error(await extractErrorMessage(res));
        }
        blob = await res.blob();
      }

      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = renderResult.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Download failed. Please try again.");
    } finally {
      setIsDownloading(false);
    }
  };

  const handleCopyTitle = async () => {
    const clean = shortsTitle.trim();
    if (!clean) return;
    try {
      await navigator.clipboard.writeText(clean);
      setCopiedTitle(true);
      setTimeout(() => setCopiedTitle(false), 2000);
    } catch {
      // ignore clipboard denial
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#0B0D11] text-[#F4F5F7]">
      <TopBar
        onExport={handleAutoProcessAndExport}
        isBusy={isAutoRunning}
        isRendering={isRendering}
        renderProgress={renderProgress}
        canExport={Boolean(session) && !isLoadingVideo}
      />

      {(errorMsg || statusToast) && (
        <div className="px-6 pt-4 max-w-[1440px] w-full mx-auto">
          {errorMsg && (
            <div className="px-4 py-2.5 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                <span>{errorMsg}</span>
              </div>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="text-rose-300 hover:text-white cursor-pointer"
                aria-label="Dismiss error"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {statusToast && !errorMsg && (
            <div className="px-4 py-2.5 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-200 text-xs flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>{statusToast}</span>
              </div>
              <button
                type="button"
                onClick={() => setStatusToast(null)}
                className="text-emerald-300 hover:text-white cursor-pointer"
                aria-label="Dismiss notification"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      )}

      <main className="flex-1 max-w-[1440px] w-full mx-auto p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Video Import (YouTube + Cookies) & Preview */}
        <div className="lg:col-span-5">
          <VideoStage
            session={session}
            isLoadingVideo={isLoadingVideo}
            loadingLabel={loadingLabel}
            onUploadVideo={handleUploadVideo}
            onDownloadYouTube={handleDownloadYouTube}
            youtubeUrl={youtubeUrl}
            onChangeYoutubeUrl={setYoutubeUrl}
            cookiesText={cookiesText}
            onChangeCookiesText={setCookiesText}
            isPlaying={isPlaying}
            onTogglePlay={handleTogglePlay}
            currentTime={currentTime}
            onSeek={handleSeek}
            videoRef={videoRef}
            abCompareOriginal={abCompareOriginal}
            onToggleAbCompare={handleToggleAbCompare}
            voiceoverCues={voiceoverCues}
            enableVoiceover={enableVoiceover}
            watermark={watermark}
            showMaskGuide={showMaskGuide}
          />
        </div>

        {/* Right: Streamlined 2-Step Shorts Workflow */}
        <div className="lg:col-span-7 rounded-xl bg-[#13161D] border border-white/[0.08] p-6 flex flex-col gap-6">
          {/* Render Progress & Countdown */}
          {isRendering && renderProgress && (
            <div className="p-4 rounded-xl bg-[#0B0D11] border border-rose-500/40 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Loader2 className="w-4 h-4 text-rose-400 animate-spin shrink-0" />
                  <span className="text-sm font-semibold text-white">
                    {renderProgress.stageLabel || "Exporting Final Short"} · {renderProgress.progressPct}%
                  </span>
                </div>
                <div className="inline-flex items-center gap-1.5 text-xs font-mono tabular-nums text-rose-300">
                  <Clock className="w-3.5 h-3.5" />
                  <span>{formatEta(renderProgress.etaSec)} remaining</span>
                </div>
              </div>
              <div className="w-full h-2 rounded-full bg-white/[0.08] overflow-hidden">
                <div
                  style={{ width: `${Math.max(3, renderProgress.progressPct)}%` }}
                  className="h-full bg-rose-500 transition-all duration-300"
                />
              </div>
            </div>
          )}

          {/* Ready Video Output + Download */}
          {renderResult && !isRendering && (
            <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                  <div>
                    <div className="text-sm font-semibold text-white">Ready to Download</div>
                    <div className="text-xs text-slate-300 font-mono tabular-nums">
                      {renderResult.filename} · {(renderResult.sizeBytes / (1024 * 1024)).toFixed(1)} MB
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleReliableDownload}
                  disabled={isDownloading}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{isDownloading ? "Downloading..." : "Download MP4"}</span>
                </button>
              </div>

              <video
                src={apiUrl(renderResult.previewUrl)}
                controls
                playsInline
                className="w-full max-h-[320px] rounded-lg bg-black border border-white/[0.1]"
              />
            </div>
          )}

          {/* 1. Channel Watermark Replacement */}
          <div className="flex flex-col gap-3 pb-5 border-b border-white/[0.08]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  01. Channel Watermark Replacement
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Erases @DEAGZZZSHORTS completely and overlays your handle with zero background box.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={watermark.newHandle}
                  onChange={(e) => setWatermark({ ...watermark, newHandle: e.target.value })}
                  className="w-36 px-3 py-1.5 rounded-lg bg-[#0B0D11] border border-white/[0.12] focus:border-rose-500 focus:outline-none text-xs font-semibold text-white"
                />
                <button
                  type="button"
                  onClick={() => setShowAdvancedWatermark((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-xs text-slate-300 cursor-pointer"
                >
                  <span>Position</span>
                  {showAdvancedWatermark ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            {showAdvancedWatermark && (
              <div className="p-3.5 rounded-xl bg-[#0B0D11] border border-white/[0.07] grid grid-cols-2 sm:grid-cols-4 gap-3">
                <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                  <span>X ({watermark.xPct.toFixed(1)}%)</span>
                  <input
                    type="range"
                    min={0}
                    max={75}
                    step={0.5}
                    value={watermark.xPct}
                    onChange={(e) =>
                      setWatermark({ ...watermark, xPct: parseFloat(e.target.value) })
                    }
                    className="accent-rose-500"
                  />
                </label>
                <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                  <span>Y ({watermark.yPct.toFixed(1)}%)</span>
                  <input
                    type="range"
                    min={0}
                    max={95}
                    step={0.5}
                    value={watermark.yPct}
                    onChange={(e) =>
                      setWatermark({ ...watermark, yPct: parseFloat(e.target.value) })
                    }
                    className="accent-rose-500"
                  />
                </label>
                <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                  <span>Width ({watermark.wPct.toFixed(1)}%)</span>
                  <input
                    type="range"
                    min={15}
                    max={70}
                    step={0.5}
                    value={watermark.wPct}
                    onChange={(e) =>
                      setWatermark({ ...watermark, wPct: parseFloat(e.target.value) })
                    }
                    className="accent-rose-500"
                  />
                </label>
                <div className="flex items-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowMaskGuide((v) => !v)}
                    className="px-2.5 py-1.5 rounded bg-white/[0.07] text-[11px] text-slate-200 cursor-pointer"
                  >
                    {showMaskGuide ? "Hide Guide" : "Show Guide"}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 2. Male AI Voiceover Commentary & Audio Mix */}
          <div className="flex flex-col gap-4 pb-5 border-b border-white/[0.08]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  02. Male AI Voiceover Commentary
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Keeps your original video audio intact and adds crisp male narration (Fenrir · Free TTS).
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEnableVoiceover((v) => !v)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                    enableVoiceover
                      ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                      : "bg-white/[0.05] border-white/[0.08] text-slate-400"
                  }`}
                >
                  {enableVoiceover ? "Voiceover On" : "Voiceover Off"}
                </button>

                {session && (
                  <button
                    type="button"
                    onClick={() => void runAutoAnalysisAndVoice(session, enableVoiceover)}
                    disabled={isAutoRunning}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] disabled:opacity-50 text-xs font-medium text-white transition-colors cursor-pointer"
                  >
                    {isAutoRunning ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Mic className="w-3.5 h-3.5 text-rose-400" />
                    )}
                    <span>{isAutoRunning ? "Analyzing..." : "Analyze & Voice"}</span>
                  </button>
                )}
              </div>
            </div>

            {voiceoverCues.length > 0 && enableVoiceover && (
              <div className="flex flex-col divide-y divide-white/[0.06] border border-white/[0.08] rounded-xl bg-[#0B0D11] max-h-56 overflow-y-auto">
                {voiceoverCues.map((cue) => (
                  <div key={cue.id} className="p-2.5 flex items-center gap-2.5">
                    <span className="text-[11px] font-mono tabular-nums text-slate-400 w-10 shrink-0">
                      {cue.startSec.toFixed(1)}s
                    </span>
                    <input
                      type="text"
                      value={cue.text}
                      onChange={(e) =>
                        setVoiceoverCues((prev) =>
                          prev.map((c) =>
                            c.id === cue.id
                              ? { ...c, text: e.target.value, audioUrl: undefined }
                              : c
                          )
                        )
                      }
                      className="flex-1 bg-transparent text-xs text-white focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setVoiceoverCues((prev) => prev.filter((c) => c.id !== cue.id))
                      }
                      className="text-slate-500 hover:text-rose-400 p-1 cursor-pointer"
                      aria-label="Remove line"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Simple 2-Slider Audio Balance */}
            <div className="p-3 rounded-xl bg-[#0B0D11] border border-white/[0.07] grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                <div className="flex items-center justify-between">
                  <span>Original Video Audio</span>
                  <span className="font-mono tabular-nums text-slate-200">
                    {originalAudioVolume === 0 ? "Muted" : `${Math.round(originalAudioVolume * 100)}%`}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1.2}
                  step={0.05}
                  value={originalAudioVolume}
                  onChange={(e) => setOriginalAudioVolume(parseFloat(e.target.value))}
                  className="accent-rose-500"
                />
              </label>

              <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                <div className="flex items-center justify-between">
                  <span>Voiceover Boost</span>
                  <span className="font-mono tabular-nums text-emerald-300">
                    {Math.round(voiceoverVolume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.8}
                  max={2.0}
                  step={0.05}
                  disabled={!enableVoiceover}
                  value={voiceoverVolume}
                  onChange={(e) => setVoiceoverVolume(parseFloat(e.target.value))}
                  className="accent-rose-500 disabled:opacity-40"
                />
              </label>
            </div>
          </div>

          {/* 3. YouTube Shorts Title */}
          <div className="flex flex-col gap-3 pb-5 border-b border-white/[0.08]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  03. YouTube Shorts Title
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Auto-generated viral Shorts title with hashtags, ready to paste on upload.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={shortsTitle}
                onChange={(e) => setShortsTitle(e.target.value)}
                placeholder={
                  session
                    ? "Click Analyze & Voice or Auto-Process to generate a Shorts title..."
                    : "Load a Short first to generate a viral Shorts title"
                }
                className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#0B0D11] border border-white/[0.1] focus:border-rose-500/70 focus:outline-none text-xs font-medium text-white placeholder:text-slate-500"
              />
              <button
                type="button"
                onClick={() => void handleCopyTitle()}
                disabled={!shortsTitle.trim()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] disabled:opacity-40 disabled:cursor-not-allowed text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedTitle ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-emerald-300">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy Title</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Primary 1-Click Action */}
          <button
            type="button"
            onClick={handleAutoProcessAndExport}
            disabled={!session || isLoadingVideo || isAutoRunning || isRendering}
            className="w-full py-3 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            {isAutoRunning || isRendering ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>
                  {isAutoRunning
                    ? "Analyzing Video & Generating Male Voiceover..."
                    : renderProgress
                    ? `Rendering MP4 (${renderProgress.progressPct}%) · ${formatEta(
                        renderProgress.etaSec
                      )} left`
                    : "Rendering MP4..."}
                </span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                <span>Auto-Process &amp; Export Final MP4</span>
              </>
            )}
          </button>
        </div>
      </main>
    </div>
  );
}
