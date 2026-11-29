import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const YTDLP_BIN_DIR = "/tmp/klipspeed_work/bin";
const YTDLP_LOCAL_PATH = path.join(YTDLP_BIN_DIR, "yt-dlp");
const YTDLP_RELEASE_URL = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp";

const ALLOWED_YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);

let downloadPromise: Promise<string> | null = null;

export async function ensureYtDlpBinary(): Promise<string> {
  if (fs.existsSync(YTDLP_LOCAL_PATH) && fs.statSync(YTDLP_LOCAL_PATH).size > 500_000) {
    return YTDLP_LOCAL_PATH;
  }

  try {
    const { stdout } = await execFileAsync("which", ["yt-dlp"]);
    const sysPath = stdout.trim();
    if (sysPath && fs.existsSync(sysPath)) {
      return sysPath;
    }
  } catch {
    // fallback to managed binary download
  }

  if (!downloadPromise) {
    downloadPromise = (async () => {
      fs.mkdirSync(YTDLP_BIN_DIR, { recursive: true });
      const tmpPath = `${YTDLP_LOCAL_PATH}.tmp`;
      const res = await fetch(YTDLP_RELEASE_URL);
      if (!res.ok) {
        throw new Error(`Failed to download yt-dlp (${res.status}).`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 500_000) {
        throw new Error("Downloaded yt-dlp binary looks incomplete.");
      }
      fs.writeFileSync(tmpPath, buf, { mode: 0o755 });
      fs.chmodSync(tmpPath, 0o755);
      fs.renameSync(tmpPath, YTDLP_LOCAL_PATH);
      return YTDLP_LOCAL_PATH;
    })().finally(() => {
      downloadPromise = null;
    });
  }

  return downloadPromise;
}

export function validateYouTubeUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    throw new Error("Please enter a YouTube video or Shorts URL.");
  }
  if (trimmed.length > 2048) {
    throw new Error("URL is too long.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid URL format. Paste a full YouTube or Shorts link.");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Only http and https YouTube links are supported.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URL must not contain embedded credentials.");
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YOUTUBE_HOSTS.has(host)) {
    throw new Error("Only youtube.com and youtu.be links are allowed.");
  }

  return parsed.toString();
}

export interface DownloadYouTubeResult {
  videoPath: string;
  ext: string;
  title: string;
}

export async function downloadYouTubeVideo(opts: {
  url: string;
  cookiesText?: string;
  workDir: string;
}): Promise<DownloadYouTubeResult> {
  const safeUrl = validateYouTubeUrl(opts.url);
  const ytDlpBin = await ensureYtDlpBinary();

  fs.mkdirSync(opts.workDir, { recursive: true });

  const cleanCookies = typeof opts.cookiesText === "string"
    ? opts.cookiesText.replace(/\r\n/g, "\n").trim()
    : "";

  if (cleanCookies.length > 512 * 1024) {
    throw new Error("cookies.txt content exceeds maximum size (512 KB).");
  }

  const cookiesPath = cleanCookies ? path.join(opts.workDir, ".tmp_cookies.txt") : null;
  if (cookiesPath) {
    fs.writeFileSync(cookiesPath, `${cleanCookies}\n`, { encoding: "utf8", mode: 0o600 });
  }

  const outputTemplate = path.join(opts.workDir, "source.%(ext)s");
  const infoJsonPath = path.join(opts.workDir, "source.info.json");

  const args: string[] = [
    "--no-playlist",
    "--no-warnings",
    "--restrict-filenames",
    "--max-filesize",
    "500M",
    "--js-runtimes",
    "node",
    "--remote-components",
    "ejs:github",
    "-S",
    "res,fps,vbr,ext:mp4:m4a",
    "-f",
    "bv*[vcodec^=avc1]+ba[ext=m4a]/bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b",
    "--merge-output-format",
    "mp4/webm/mkv",
    "--write-info-json",
    "--no-write-thumbnail",
    "-o",
    outputTemplate,
  ];

  if (cookiesPath) {
    args.push("--cookies", cookiesPath);
  }

  args.push("--", safeUrl);

  try {
    await execFileAsync(ytDlpBin, args, {
      timeout: 180_000,
      maxBuffer: 10 * 1024 * 1024,
    });
  } catch (err) {
    const rawMsg =
      err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string"
        ? err.stderr
        : err instanceof Error
        ? err.message
        : "yt-dlp failed to download the video.";

    if (
      rawMsg.includes("Sign in to confirm") ||
      rawMsg.includes("bot") ||
      rawMsg.includes("cookies") ||
      rawMsg.includes("Login required") ||
      rawMsg.includes("age")
    ) {
      throw new Error(
        "YouTube requested authentication. Please paste valid Netscape cookies.txt content and try again."
      );
    }
    if (rawMsg.includes("Video unavailable") || rawMsg.includes("Private video")) {
      throw new Error("This YouTube video is unavailable or private.");
    }
    const cleanLine =
      rawMsg
        .split(/\r?\n/)
        .reverse()
        .find((l) => l.trim().startsWith("ERROR:")) || rawMsg.slice(-300);
    throw new Error(cleanLine.replace(/^ERROR:\s*/i, "").trim() || "YouTube download failed.");
  } finally {
    if (cookiesPath && fs.existsSync(cookiesPath)) {
      try {
        fs.unlinkSync(cookiesPath);
      } catch {
        // ignore cleanup failure
      }
    }
  }

  let title = "youtube-short";
  if (fs.existsSync(infoJsonPath)) {
    try {
      const info = JSON.parse(fs.readFileSync(infoJsonPath, "utf8")) as { title?: string };
      if (info.title && typeof info.title === "string") {
        title = info.title.trim();
      }
    } catch {
      // ignore metadata parse issue
    } finally {
      try {
        fs.unlinkSync(infoJsonPath);
      } catch {
        // ignore
      }
    }
  }

  const expectedMp4 = path.join(opts.workDir, "source.mp4");
  let finalPath = fs.existsSync(expectedMp4) ? expectedMp4 : "";

  if (!finalPath) {
    const files = fs.readdirSync(opts.workDir);
    const match = files.find(
      (f) =>
        f.startsWith("source.") &&
        !f.endsWith(".json") &&
        !f.endsWith(".part") &&
        !f.endsWith(".ytdl")
    );
    if (match) {
      finalPath = path.join(opts.workDir, match);
    }
  }

  if (!finalPath || !fs.existsSync(finalPath)) {
    throw new Error("Download completed, but the video file could not be located.");
  }

  let ext = path.extname(finalPath).toLowerCase() || ".mp4";

  // If yt-dlp fell back to MKV (e.g. mixed VP9 + AAC streams), normalize cleanly to browser-compatible MP4
  if (ext !== ".mp4" && ext !== ".webm") {
    const { stdout: probeOut } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-show_streams",
      "-of",
      "json",
      finalPath,
    ]);
    const info = JSON.parse(probeOut) as {
      streams?: Array<{ codec_type?: string; codec_name?: string }>;
    };
    const vCodec = (info.streams || []).find((s) => s.codec_type === "video")?.codec_name || "";
    const aCodec = (info.streams || []).find((s) => s.codec_type === "audio")?.codec_name || "";

    const mp4Path = path.join(opts.workDir, "source.mp4");
    const vArgs =
      vCodec === "h264"
        ? ["-c:v", "copy"]
        : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p"];
    const aArgs =
      aCodec === "aac" || aCodec === "mp3"
        ? ["-c:a", "copy"]
        : ["-c:a", "aac", "-b:a", "192k"];

    await execFileAsync(
      "ffmpeg",
      ["-y", "-i", finalPath, ...vArgs, ...aArgs, "-movflags", "+faststart", mp4Path],
      { timeout: 180_000, maxBuffer: 10 * 1024 * 1024 }
    );

    if (fs.existsSync(mp4Path) && fs.statSync(mp4Path).size > 0) {
      try {
        fs.unlinkSync(finalPath);
      } catch {
        // ignore cleanup error
      }
      finalPath = mp4Path;
      ext = ".mp4";
    }
  }

  return {
    videoPath: finalPath,
    ext,
    title,
  };
}
