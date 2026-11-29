import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import multer from "multer";
import { createServer as createViteServer } from "vite";
import {
  analyzeShortsVideo,
  generateMaleVoiceover,
  type CommentaryMode,
  type MaleVoiceName,
  type VoiceoverCue,
} from "./server/gemini.ts";
import {
  prepareOriginalAudio,
  probeVideo,
  renderFinalShort,
  type RenderProgressInfo,
  type VideoMetadata,
  type WatermarkConfig,
} from "./server/videoProcessor.ts";
import { downloadYouTubeVideo } from "./server/ytdlp.ts";

const WORK_ROOT = "/tmp/klipspeed_work";
const VIDEOS_DIR = path.join(WORK_ROOT, "videos");
const VOICEOVER_DIR = path.join(WORK_ROOT, "voiceovers");
const EXPORTS_DIR = path.join(WORK_ROOT, "exports");

for (const dir of [VIDEOS_DIR, VOICEOVER_DIR, EXPORTS_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

interface VideoSession {
  id: string;
  name: string;
  videoPath: string;
  videoUrl: string;
  workDir: string;
  meta: VideoMetadata;
}

interface RenderJobState {
  jobId: string;
  status: "running" | "completed" | "failed";
  stageLabel?: string;
  progressPct: number;
  encodedSec: number;
  totalSec: number;
  etaSec: number;
  speed: string;
  result?: {
    downloadUrl: string;
    previewUrl: string;
    filename: string;
    sizeBytes: number;
  };
  error?: string;
}

const videoRegistry = new Map<string, VideoSession>();
const renderJobs = new Map<string, RenderJobState>();

const upload = multer({
  dest: path.join(WORK_ROOT, "uploads_tmp"),
  limits: { fileSize: 250 * 1024 * 1024 },
});

async function registerVideoSession(
  id: string,
  name: string,
  videoPath: string,
  videoUrl: string
) {
  const workDir = path.join(VIDEOS_DIR, id);
  const meta = await probeVideo(videoPath);
  const audioInfo = await prepareOriginalAudio(
    videoPath,
    workDir,
    meta.durationSec,
    meta.hasAudio
  );
  const session: VideoSession = { id, name, videoPath, videoUrl, workDir, meta };
  videoRegistry.set(id, session);
  fs.writeFileSync(
    path.join(workDir, "session.json"),
    JSON.stringify({ id, name, videoPath, videoUrl, meta })
  );

  return {
    videoId: id,
    name,
    videoUrl,
    audioUrl: `/api/work/videos/${id}/original.wav`,
    meta,
    waveformPeaks: audioInfo.waveformPeaks,
  };
}

async function ensureSession(videoId: string): Promise<VideoSession | null> {
  const existing = videoRegistry.get(videoId);
  if (existing) return existing;

  const workDir = path.join(VIDEOS_DIR, path.basename(videoId));
  const sessionFile = path.join(workDir, "session.json");
  if (fs.existsSync(sessionFile)) {
    try {
      const saved = JSON.parse(fs.readFileSync(sessionFile, "utf8")) as VideoSession;
      if (fs.existsSync(saved.videoPath)) {
        const s: VideoSession = { ...saved, workDir };
        videoRegistry.set(videoId, s);
        return s;
      }
    } catch {
      // ignore corrupt file
    }
  }

  return null;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "25mb" }));

  const allowedOrigins = (process.env.CORS_ORIGIN || "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  if (allowedOrigins.length > 0) {
    app.use((req, res, next) => {
      const origin = typeof req.headers.origin === "string" ? req.headers.origin.replace(/\/+$/, "") : "";
      if (allowedOrigins.includes("*")) {
        res.setHeader("Access-Control-Allow-Origin", "*");
      } else if (origin && allowedOrigins.includes(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
      }
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Range");
      res.setHeader(
        "Access-Control-Expose-Headers",
        "Content-Range, Accept-Ranges, Content-Length, Content-Disposition"
      );
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
      next();
    });
  }

  app.use("/api/work", express.static(WORK_ROOT));
  app.use("/assets", express.static(path.resolve(process.cwd(), "public/assets")));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.post("/api/video/youtube", async (req, res) => {
    const id = `vid-${crypto.randomBytes(5).toString("hex")}`;
    const workDir = path.join(VIDEOS_DIR, id);
    try {
      const url = typeof req.body?.url === "string" ? req.body.url : "";
      const cookiesText = typeof req.body?.cookiesText === "string" ? req.body.cookiesText : "";

      const downloaded = await downloadYouTubeVideo({
        url,
        cookiesText,
        workDir,
      });

      const safeTitle = downloaded.title.replace(/[\\/:*?"<>|]/g, " ").trim() || `short-${id}`;
      const displayName = safeTitle.endsWith(downloaded.ext)
        ? safeTitle
        : `${safeTitle}${downloaded.ext}`;

      const payload = await registerVideoSession(
        id,
        displayName,
        downloaded.videoPath,
        `/api/work/videos/${id}/source${downloaded.ext}`
      );
      res.json(payload);
    } catch (err) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
      const msg = err instanceof Error ? err.message : "Failed to download YouTube video.";
      const isClientErr =
        msg.includes("URL") ||
        msg.includes("youtube.com") ||
        msg.includes("cookies") ||
        msg.includes("Please enter") ||
        msg.includes("unavailable") ||
        msg.includes("Private");
      res.status(isClientErr ? 400 : 500).json({ error: msg });
    }
  });

  app.post("/api/video/upload", upload.single("video"), async (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: "No video file uploaded." });
        return;
      }
      const id = `vid-${crypto.randomBytes(5).toString("hex")}`;
      const workDir = path.join(VIDEOS_DIR, id);
      fs.mkdirSync(workDir, { recursive: true });
      const ext = path.extname(req.file.originalname || ".mp4") || ".mp4";
      const destPath = path.join(workDir, `source${ext}`);
      fs.renameSync(req.file.path, destPath);

      const payload = await registerVideoSession(
        id,
        req.file.originalname || `short-${id}${ext}`,
        destPath,
        `/api/work/videos/${id}/source${ext}`
      );
      res.json(payload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to process uploaded video.";
      res.status(500).json({ error: msg });
    }
  });

  app.post("/api/video/:videoId/analyze", async (req, res) => {
    try {
      const session = await ensureSession(req.params.videoId);
      if (!session) {
        res.status(404).json({ error: "Video session not found. Reload the video first." });
        return;
      }
      const commentaryMode: CommentaryMode =
        req.body?.commentaryMode === "captions" || req.body?.commentaryMode === "commentary"
          ? req.body.commentaryMode
          : "hybrid";

      const analysis = await analyzeShortsVideo(
        session.videoPath,
        session.workDir,
        session.meta.durationSec,
        commentaryMode
      );
      res.json({ analysis });
    } catch (err) {
      console.error("Video analysis error:", err);
      const msg = err instanceof Error ? err.message : "Gemini video analysis failed.";
      res.status(500).json({ error: msg });
    }
  });

  app.post("/api/voiceover/generate", async (req, res) => {
    try {
      const voiceName: MaleVoiceName =
        req.body?.voiceName === "Charon" || req.body?.voiceName === "Puck"
          ? req.body.voiceName
          : "Fenrir";
      const cues = (req.body?.cues || []) as VoiceoverCue[];
      if (!Array.isArray(cues) || cues.length === 0) {
        res.status(400).json({ error: "Provide at least one voiceover cue." });
        return;
      }

      const updated: VoiceoverCue[] = [];
      for (const cue of cues) {
        const cleanText = String(cue.text || "").trim();
        if (!cleanText) continue;
        const hash = crypto
          .createHash("sha1")
          .update(`v3:${voiceName}:${cue.style}:${cleanText}`)
          .digest("hex")
          .slice(0, 12);
        const filename = `${cue.id}_${hash}.wav`;
        const wavPath = path.join(VOICEOVER_DIR, filename);

        let actualDurationSec = cue.actualDurationSec || 2.0;
        if (!fs.existsSync(wavPath)) {
          const result = await generateMaleVoiceover(
            cleanText,
            voiceName,
            cue.style || "commentator",
            wavPath
          );
          actualDurationSec = result.durationSec;
        } else {
          const { durationSec } = await probeVideo(wavPath).catch(() => ({ durationSec: 2.0 }));
          actualDurationSec = durationSec || 2.0;
        }

        updated.push({
          ...cue,
          audioUrl: `/api/work/voiceovers/${filename}`,
          actualDurationSec,
        });
      }

      res.json({ cues: updated });
    } catch (err) {
      console.error("Voiceover synthesis error:", err);
      const msg = err instanceof Error ? err.message : "Voiceover generation failed.";
      res.status(500).json({ error: msg });
    }
  });

  app.post("/api/render", async (req, res) => {
    try {
      const {
        videoId,
        originalAudioVolume = 0.85,
        voiceoverCues = [],
        voiceoverVolume = 1.5,
        enableVoiceover = true,
        watermark,
      } = req.body as {
        videoId: string;
        originalAudioVolume: number;
        voiceoverCues: VoiceoverCue[];
        voiceoverVolume: number;
        enableVoiceover: boolean;
        watermark: WatermarkConfig;
      };

      const session = await ensureSession(videoId);
      if (!session) {
        res.status(404).json({ error: "Video session not found. Please reload video." });
        return;
      }

      const originalWavPath = path.join(session.workDir, "original.wav");

      const safeVoVol = Number.isFinite(Number(voiceoverVolume)) ? Number(voiceoverVolume) : 1.5;
      const voiceoverClips = enableVoiceover
        ? (voiceoverCues || [])
            .filter((c) => c.audioUrl)
            .map((c) => {
              const file = path.basename(c.audioUrl!);
              return {
                wavPath: path.join(VOICEOVER_DIR, file),
                startSec: Number(c.startSec) || 0,
                volume: safeVoVol,
                durationSec:
                  Number(c.actualDurationSec) ||
                  Math.max(1.5, (Number(c.endSec) || 0) - (Number(c.startSec) || 0)),
              };
            })
            .filter((c) => fs.existsSync(c.wavPath))
        : [];

      const jobId = `klipspeed_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
      const outputFilename = `${jobId}.mp4`;
      const outputPath = path.join(EXPORTS_DIR, outputFilename);

      const estRenderSec = Math.max(6, Math.round(session.meta.durationSec * 0.65));

      const jobState: RenderJobState = {
        jobId,
        status: "running",
        stageLabel: "Encoding final MP4...",
        progressPct: 1,
        encodedSec: 0,
        totalSec: Math.max(1, session.meta.durationSec),
        etaSec: estRenderSec,
        speed: "1.0x",
      };
      renderJobs.set(jobId, jobState);

      res.json({ jobId });

      void (async () => {
        if (!fs.existsSync(originalWavPath)) {
          await prepareOriginalAudio(
            session.videoPath,
            session.workDir,
            session.meta.durationSec,
            session.meta.hasAudio
          );
        }

        const currentBeforeRender = renderJobs.get(jobId);
        if (currentBeforeRender) {
          currentBeforeRender.stageLabel = "Mixing voiceover & encoding final MP4...";
        }

        await renderFinalShort(
          {
            videoPath: session.videoPath,
            meta: session.meta,
            originalWavPath,
            originalAudioVolume: Number.isFinite(Number(originalAudioVolume))
              ? Number(originalAudioVolume)
              : 0.85,
            voiceoverClips,
            watermark: watermark || {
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
            },
            outputPath,
          },
          (progress: RenderProgressInfo) => {
            const current = renderJobs.get(jobId);
            if (!current) return;
            current.stageLabel = "Mixing voiceover & encoding final MP4...";
            current.progressPct = progress.progressPct;
            current.encodedSec = progress.encodedSec;
            current.totalSec = progress.totalSec;
            current.etaSec = progress.etaSec;
            current.speed = progress.speed;
          }
        );

        const stats = fs.statSync(outputPath);
        const current = renderJobs.get(jobId);
        if (!current) return;
        current.status = "completed";
        current.stageLabel = "Completed";
        current.progressPct = 100;
        current.encodedSec = current.totalSec;
        current.etaSec = 0;
        current.result = {
          downloadUrl: `/api/exports/${outputFilename}`,
          previewUrl: `/api/work/exports/${outputFilename}`,
          filename: `KLIPSPEED_${path.basename(session.name, path.extname(session.name))}.mp4`,
          sizeBytes: stats.size,
        };
      })().catch((err) => {
        console.error("Background render error:", err);
        const current = renderJobs.get(jobId);
        if (!current) return;
        current.status = "failed";
        current.error = err instanceof Error ? err.message : "Video export render failed.";
      });
    } catch (err) {
      console.error("Render init error:", err);
      const msg = err instanceof Error ? err.message : "Video export render failed.";
      res.status(500).json({ error: msg });
    }
  });

  app.get("/api/render/:jobId/status", (req, res) => {
    const job = renderJobs.get(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: "Render job not found." });
      return;
    }
    res.json(job);
  });

  app.get("/api/exports/:filename", (req, res) => {
    const safeName = path.basename(req.params.filename);
    const fullPath = path.join(EXPORTS_DIR, safeName);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: "Rendered file not found. Please render the video again." });
      return;
    }
    const downloadAs =
      typeof req.query.name === "string" && req.query.name.trim()
        ? req.query.name.trim().replace(/[^a-zA-Z0-9._-]/g, "_")
        : safeName;

    const stat = fs.statSync(fullPath);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Disposition", `attachment; filename="${downloadAs}"`);
    res.setHeader("Cache-Control", "no-store");

    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === "string" && rangeHeader.startsWith("bytes=")) {
      const match = rangeHeader.match(/^bytes=(\d+)-(\d*)$/);
      if (!match) {
        res.status(416).setHeader("Content-Range", `bytes */${stat.size}`).end();
        return;
      }
      const start = Number(match[1]);
      const requestedEnd = match[2]
        ? Number(match[2])
        : Math.min(stat.size - 1, start + 16 * 1024 * 1024 - 1);
      const end = Math.min(stat.size - 1, requestedEnd);

      if (!Number.isFinite(start) || !Number.isFinite(end) || start >= stat.size || start > end) {
        res.status(416).setHeader("Content-Range", `bytes */${stat.size}`).end();
        return;
      }

      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
      res.setHeader("Content-Length", String(end - start + 1));
      fs.createReadStream(fullPath, { start, end }).pipe(res);
      return;
    }

    res.setHeader("Content-Length", String(stat.size));
    fs.createReadStream(fullPath).pipe(res);
  });

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, "0.0.0.0", () => {
    console.log(`KLIPSPEED Studio listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
