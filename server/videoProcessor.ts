import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface VideoMetadata {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

export async function probeVideo(videoPath: string): Promise<VideoMetadata> {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-show_streams",
    "-show_format",
    "-of",
    "json",
    videoPath,
  ]);
  const info = JSON.parse(stdout);
  const vStream = (info.streams || []).find((s: { codec_type: string }) => s.codec_type === "video");
  const aStream = (info.streams || []).find((s: { codec_type: string }) => s.codec_type === "audio");

  let fps = 30;
  if (vStream?.r_frame_rate) {
    const [num, den] = String(vStream.r_frame_rate).split("/").map(Number);
    if (num && den) fps = Math.round((num / den) * 100) / 100;
  }

  return {
    durationSec: parseFloat(info.format?.duration || vStream?.duration || "0") || 0,
    width: Number(vStream?.width || 1080),
    height: Number(vStream?.height || 1440),
    fps,
    hasAudio: Boolean(aStream),
  };
}

export async function prepareOriginalAudio(
  videoPath: string,
  workDir: string,
  durationSec: number,
  hasAudio: boolean
): Promise<{
  originalWav: string;
  waveformPeaks: number[];
}> {
  fs.mkdirSync(workDir, { recursive: true });
  const originalWav = path.join(workDir, "original.wav");

  if (!fs.existsSync(originalWav)) {
    if (hasAudio) {
      await execFileAsync("ffmpeg", [
        "-y",
        "-i",
        videoPath,
        "-vn",
        "-ar",
        "44100",
        "-ac",
        "2",
        originalWav,
      ]);
    } else {
      await execFileAsync("ffmpeg", [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=44100:cl=stereo",
        "-t",
        Math.max(1, durationSec).toFixed(3),
        originalWav,
      ]);
    }
  }

  const waveformPeaks = computeWavPeaks(originalWav, 140);
  return {
    originalWav,
    waveformPeaks,
  };
}

export function computeWavPeaks(wavPath: string, bucketCount = 140): number[] {
  try {
    const buf = fs.readFileSync(wavPath);
    const dataOffset = 44;
    if (buf.length <= dataOffset) return Array(bucketCount).fill(0.2);
    const totalSamples = Math.floor((buf.length - dataOffset) / 4);
    const step = Math.max(1, Math.floor(totalSamples / bucketCount));
    const peaks: number[] = [];

    for (let b = 0; b < bucketCount; b++) {
      const startFrame = b * step;
      const endFrame = Math.min(totalSamples, startFrame + step);
      let maxVal = 0;
      const sampleStride = Math.max(1, Math.floor((endFrame - startFrame) / 60));
      for (let f = startFrame; f < endFrame; f += sampleStride) {
        const byteIdx = dataOffset + f * 4;
        if (byteIdx + 3 < buf.length) {
          const l = Math.abs(buf.readInt16LE(byteIdx));
          const r = Math.abs(buf.readInt16LE(byteIdx + 2));
          const m = l > r ? l : r;
          if (m > maxVal) maxVal = m;
        }
      }
      peaks.push(Math.min(1, maxVal / 32768));
    }
    return peaks;
  } catch {
    return Array(bucketCount).fill(0.25);
  }
}

interface LoudnormStats {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
}

/**
 * Normalizes a voiceover WAV clip to consistent broadcast loudness (-13 LUFS, -3.5 dBTP)
 * regardless of clip duration (pads silence before EBU R128 analysis so clips < 3s never fall
 * through un-normalized, then trims back to the exact original duration).
 */
export async function normalizeVoiceoverWav(
  inputPath: string,
  outputPath: string,
  applyBroadcastEq = true
): Promise<{ durationSec: number }> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const meta = await probeVideo(inputPath).catch(() => ({ durationSec: 2.5 }));
  const origDur = Math.max(0.2, meta.durationSec || 2.5);
  const padSec = 4.0;
  const paddedDur = (origDur + padSec).toFixed(3);
  const eqPrefix = applyBroadcastEq
    ? "highpass=f=85,equalizer=f=2800:width_type=o:w=1.5:g=3.5,"
    : "";

  let stats: LoudnormStats | null = null;
  try {
    const pass1 = await new Promise<string>((resolve, reject) => {
      const proc = spawn("ffmpeg", [
        "-i",
        inputPath,
        "-af",
        `${eqPrefix}apad=pad_dur=${padSec},loudnorm=I=-13:TP=-3.5:LRA=5:print_format=json`,
        "-t",
        paddedDur,
        "-f",
        "null",
        "-",
      ]);
      let stderr = "";
      proc.stderr.on("data", (c: Buffer) => {
        stderr += c.toString("utf8");
      });
      proc.on("error", reject);
      proc.on("close", (code) => {
        if (code === 0) resolve(stderr);
        else reject(new Error(`loudnorm pass1 exited ${code}`));
      });
    });

    const jsonMatch = pass1.match(/\{[\s\S]*"input_i"[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as LoudnormStats;
      const inI = Number(parsed.input_i);
      const inTp = Number(parsed.input_tp);
      const inLra = Number(parsed.input_lra);
      const inThresh = Number(parsed.input_thresh);
      const offset = Number(parsed.target_offset);
      if (
        Number.isFinite(inI) &&
        inI > -60 &&
        Number.isFinite(inTp) &&
        Number.isFinite(inLra) &&
        Number.isFinite(inThresh) &&
        Number.isFinite(offset)
      ) {
        stats = parsed;
      }
    }
  } catch {
    stats = null;
  }

  const filterChain = stats
    ? `${eqPrefix}apad=pad_dur=${padSec},loudnorm=I=-13:TP=-3.5:LRA=5:measured_I=${stats.input_i}:measured_TP=${stats.input_tp}:measured_LRA=${stats.input_lra}:measured_thresh=${stats.input_thresh}:offset=${stats.target_offset}:linear=true,atrim=0:${origDur.toFixed(4)},asetpts=PTS-STARTPTS`
    : `${eqPrefix}dynaudnorm=f=150:g=11:p=0.66:m=20.0`;

  await execFileAsync("ffmpeg", [
    "-y",
    "-i",
    inputPath,
    "-ar",
    "44100",
    "-ac",
    "2",
    "-af",
    filterChain,
    outputPath,
  ]);

  const outMeta = await probeVideo(outputPath).catch(() => ({ durationSec: origDur }));
  return { durationSec: outMeta.durationSec || origDur };
}

async function ensureNormalizedVoiceoverClip(
  wavPath: string,
  tempWorkDir: string,
  index: number
): Promise<{ path: string; isTemp: boolean }> {
  try {
    const stderr = await new Promise<string>((resolve, reject) => {
      const proc = spawn("ffmpeg", ["-i", wavPath, "-af", "volumedetect", "-f", "null", "-"]);
      let errOut = "";
      proc.stderr.on("data", (c: Buffer) => {
        errOut += c.toString("utf8");
      });
      proc.on("error", reject);
      proc.on("close", (code) => {
        if (code === 0) resolve(errOut);
        else reject(new Error(`volumedetect failed (${code})`));
      });
    });

    const meanMatch = stderr.match(/mean_volume:\s*([-\d.]+)\s*dB/);
    const maxMatch = stderr.match(/max_volume:\s*([-\d.]+)\s*dB/);
    const meanDb = meanMatch ? parseFloat(meanMatch[1]) : -99;
    const maxDb = maxMatch ? parseFloat(maxMatch[1]) : -99;

    // Already within the target speech loudness window (-20.5..-13.5 dB mean, -6.0..-1.5 dB peak)
    if (
      Number.isFinite(meanDb) &&
      Number.isFinite(maxDb) &&
      meanDb >= -20.5 &&
      meanDb <= -13.5 &&
      maxDb >= -6.0 &&
      maxDb <= -1.5
    ) {
      return { path: wavPath, isTemp: false };
    }
  } catch {
    // Re-normalize on probe failure
  }

  const normPath = path.join(
    tempWorkDir,
    `vo_norm_${index}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.wav`
  );
  await normalizeVoiceoverWav(wavPath, normPath, false);
  return { path: normPath, isTemp: true };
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

export interface VoiceoverRenderClip {
  wavPath: string;
  startSec: number;
  volume: number;
  durationSec?: number;
}

export interface RenderShortOptions {
  videoPath: string;
  meta: VideoMetadata;
  originalWavPath: string;
  originalAudioVolume: number;
  voiceoverClips: VoiceoverRenderClip[];
  watermark: WatermarkConfig;
  outputPath: string;
}

export interface RenderProgressInfo {
  progressPct: number;
  encodedSec: number;
  totalSec: number;
  etaSec: number;
  speed: string;
}

function buildOriginalAudioDuckingExpression(
  baseVol: number,
  voiceovers: Array<{ startSec: number; durationSec: number }>
): string {
  if (baseVol <= 0) return "0";
  if (!voiceovers.length) return baseVol.toFixed(3);
  const duckedVol = (baseVol * 0.38).toFixed(3);
  const conditions = voiceovers
    .map((v) => {
      const s = Math.max(0, v.startSec - 0.1).toFixed(2);
      const e = (v.startSec + Math.max(1.2, v.durationSec) + 0.15).toFixed(2);
      return `between(t,${s},${e})`;
    })
    .join("+");
  return `if(${conditions},${duckedVol},${baseVol.toFixed(3)})`;
}

function escapeDrawtext(txt: string): string {
  return txt
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\u2019")
    .replace(/:/g, "\\:")
    .replace(/%/g, "\\%");
}

export async function renderFinalShort(
  opts: RenderShortOptions,
  onProgress?: (info: RenderProgressInfo) => void
): Promise<void> {
  const {
    videoPath,
    meta,
    originalWavPath,
    originalAudioVolume,
    voiceoverClips,
    watermark,
    outputPath,
  } = opts;

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const tempOutputPath = outputPath.replace(/\.mp4$/i, "_tmp.mp4");
  if (fs.existsSync(tempOutputPath)) fs.unlinkSync(tempOutputPath);

  const args: string[] = [
    "-y",
    "-progress",
    "pipe:1",
    "-nostats",
    "-i",
    videoPath,
    "-i",
    originalWavPath,
  ];
  let nextInputIdx = 2;

  const validVoiceovers = voiceoverClips.filter((v) => fs.existsSync(v.wavPath));
  const voInputIndices: Array<{ idx: number; clip: VoiceoverRenderClip; durationSec: number }> = [];
  const tempNormFiles: string[] = [];

  for (let i = 0; i < validVoiceovers.length; i++) {
    const clip = validVoiceovers[i];
    const resolved = await ensureNormalizedVoiceoverClip(
      clip.wavPath,
      path.dirname(outputPath),
      i
    );
    if (resolved.isTemp) {
      tempNormFiles.push(resolved.path);
    }
    let dur = Number(clip.durationSec) || 0;
    if (!dur || dur <= 0) {
      const voMeta = await probeVideo(resolved.path).catch(() => ({ durationSec: 2.5 }));
      dur = voMeta.durationSec || 2.5;
    }
    args.push("-i", resolved.path);
    voInputIndices.push({ idx: nextInputIdx++, clip, durationSec: dur });
  }

  const filterParts: string[] = [];

  // 1. Enforce 3:4 output aspect ratio & video watermark replacement filter chain
  const srcW = Math.max(2, meta.width || 1080);
  const srcH = Math.max(2, meta.height || 1440);
  const needsRatioCrop = Math.abs(srcW / srcH - 3 / 4) > 0.015;
  const outW = needsRatioCrop
    ? Math.max(2, Math.floor(Math.min(srcW, (srcH * 3) / 4) / 2) * 2)
    : srcW - (srcW % 2);
  const outH = needsRatioCrop
    ? Math.max(2, Math.floor(Math.min(srcH, (srcW * 4) / 3) / 2) * 2)
    : srcH - (srcH % 2);

  const videoPreFilters: string[] = [];
  if (needsRatioCrop) {
    videoPreFilters.push(`crop=${outW}:${outH}:(iw-${outW})/2:(ih-${outH})/2`, "setsar=1");
  }

  let videoOutLabel = "0:v";
  if (watermark.enabled) {
    const px = Math.max(2, Math.round((watermark.xPct / 100) * outW));
    const py = Math.max(2, Math.round((watermark.yPct / 100) * outH));
    const pw = Math.max(
      24,
      Math.min(outW - px - 2, Math.round((watermark.wPct / 100) * outW))
    );
    const ph = Math.max(
      18,
      Math.min(outH - py - 2, Math.round((watermark.hPct / 100) * outH))
    );

    const fontFile =
      watermark.fontStyle === "mono"
        ? "/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-ExtraBold.ttf"
        : "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
    const fontSize = Math.max(18, Math.round((watermark.fontSizePct / 100) * outH));
    const handleText = escapeDrawtext(watermark.newHandle || "@KLIPSPEED");
    const op = Math.max(0.2, Math.min(1, watermark.opacity)).toFixed(2);

    const centerX = `${px}+(${pw}-text_w)/2`;
    const centerY = `${py}+(${ph}-text_h)/2`;

    const wmFilters =
      watermark.maskMode === "pill"
        ? [
            `drawbox=x=${px}:y=${py}:w=${pw}:h=${ph}:color=0x090B10@0.88:t=fill`,
            `drawtext=fontfile='${fontFile}':text='${handleText}':fontsize=${fontSize}:fontcolor=white@${op}:borderw=1.5:bordercolor=black@0.8:shadowcolor=black@0.9:shadowx=2:shadowy=2:x=${centerX}:y=${centerY}`,
          ]
        : [
            `delogo=x=${px}:y=${py}:w=${pw}:h=${ph}:show=0`,
            `drawtext=fontfile='${fontFile}':text='${handleText}':fontsize=${fontSize}:fontcolor=white@${op}:borderw=3:bordercolor=black@0.9:shadowcolor=black@0.9:shadowx=2:shadowy=3:x=${centerX}:y=${centerY}`,
          ];

    filterParts.push(`[0:v]${[...videoPreFilters, ...wmFilters].join(",")}[vout]`);
    videoOutLabel = "[vout]";
  } else if (videoPreFilters.length > 0) {
    filterParts.push(`[0:v]${videoPreFilters.join(",")}[vout]`);
    videoOutLabel = "[vout]";
  }

  // 2. Original video audio (kept intact, gently ducked only when AI voiceover speaks) + AI Male Voiceover Cues
  const fmt = "aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo";
  const effectiveOrigVol = Math.max(0, originalAudioVolume);
  const origVolExpr =
    effectiveOrigVol <= 0
      ? "0"
      : buildOriginalAudioDuckingExpression(
          effectiveOrigVol,
          voInputIndices.map((v) => ({ startSec: v.clip.startSec, durationSec: v.durationSec }))
        );

  filterParts.push(`[1:a]${fmt},volume='${origVolExpr}':eval=frame,${fmt}[orig_audio]`);

  let finalAudioLabel = "[orig_audio]";
  if (voInputIndices.length > 0) {
    const delayedLabels: string[] = [];
    voInputIndices.forEach((item, i) => {
      const delayMs = Math.max(0, Math.round(item.clip.startSec * 1000));
      const lbl = `vo${i}`;
      filterParts.push(
        `[${item.idx}:a]${fmt},adelay=${delayMs}|${delayMs},volume=${item.clip.volume.toFixed(2)}[${lbl}]`
      );
      delayedLabels.push(`[${lbl}]`);
    });
    const allInputs = ["[orig_audio]", ...delayedLabels].join("");
    filterParts.push(
      `${allInputs}amix=inputs=${1 + delayedLabels.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.96:level=0[aout]`
    );
    finalAudioLabel = "[aout]";
  } else {
    filterParts.push(`[orig_audio]alimiter=limit=0.96:level=0[aout]`);
    finalAudioLabel = "[aout]";
  }

  args.push(
    "-filter_complex",
    filterParts.join(";"),
    "-map",
    videoOutLabel,
    "-map",
    finalAudioLabel,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-profile:v",
    "high",
    "-crf",
    "19",
    "-maxrate",
    "6000k",
    "-bufsize",
    "12000k",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    "-shortest",
    tempOutputPath
  );

  const totalSec = Math.max(1, meta.durationSec);
  const startTimeMs = Date.now();

  try {
    await new Promise<void>((resolve, reject) => {
      const proc = spawn("ffmpeg", args);
      let stderrTail = "";
      let stdoutBuf = "";
      let lastSpeed = "1.0x";
      let lastEncodedSec = 0;

      proc.stdout.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf8");
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? "";

        let updated = false;
        for (const line of lines) {
          const [k, v] = line.split("=");
          if (!k || v === undefined) continue;
          if (k === "out_time_us" || k === "out_time_ms") {
            const val = parseInt(v, 10);
            if (!Number.isNaN(val) && val >= 0) {
              lastEncodedSec = Math.min(totalSec, val / 1_000_000);
              updated = true;
            }
          } else if (k === "speed") {
            const clean = v.trim();
            if (clean && clean !== "N/A") {
              lastSpeed = clean;
            }
          }
        }

        if (updated && onProgress) {
          const pct = Math.min(98, Math.max(1, Math.round((lastEncodedSec / totalSec) * 100)));
          const elapsedSec = Math.max(0.5, (Date.now() - startTimeMs) / 1000);
          const speedNum = parseFloat(lastSpeed.replace("x", ""));
          let etaSec = 0;
          if (!Number.isNaN(speedNum) && speedNum > 0.05) {
            etaSec = Math.max(1, Math.ceil((totalSec - lastEncodedSec) / speedNum));
          } else if (lastEncodedSec > 0.5) {
            const rate = lastEncodedSec / elapsedSec;
            etaSec = Math.max(1, Math.ceil((totalSec - lastEncodedSec) / rate));
          } else {
            etaSec = Math.ceil(totalSec * 0.6);
          }

          onProgress({
            progressPct: pct,
            encodedSec: lastEncodedSec,
            totalSec,
            etaSec,
            speed: lastSpeed,
          });
        }
      });

      proc.stderr.on("data", (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2500);
      });

      proc.on("error", (err) => reject(err));
      proc.on("close", (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`FFmpeg render failed (code ${code}): ${stderrTail}`));
        }
      });
    });

    // Atomically move finished MP4 and verify valid moov atom via ffprobe before reporting ready
    fs.renameSync(tempOutputPath, outputPath);
  } finally {
    for (const tmp of tempNormFiles) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
    }
  }
  const verified = await probeVideo(outputPath);
  if (!verified.durationSec || verified.durationSec < 0.5) {
    throw new Error("Rendered MP4 failed integrity check.");
  }
}
