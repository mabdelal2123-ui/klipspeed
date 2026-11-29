import { GoogleGenAI, Type } from "@google/genai";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { normalizeVoiceoverWav } from "./videoProcessor.ts";

const execFileAsync = promisify(execFile);

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is missing. Configure your Gemini API key in Settings > Secrets."
    );
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function isTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("503") ||
    msg.includes("UNAVAILABLE") ||
    msg.includes("high demand") ||
    msg.includes("429") ||
    msg.includes("RESOURCE_EXHAUSTED")
  );
}

async function generateWithRetry(
  ai: GoogleGenAI,
  models: string[],
  buildParams: (model: string) => Parameters<GoogleGenAI["models"]["generateContent"]>[0]
) {
  let lastError: unknown;
  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    try {
      return await ai.models.generateContent(buildParams(model));
    } catch (err) {
      lastError = err;
      if (!isTransientError(err) || i === models.length - 1) {
        throw err;
      }
      const delayMs = 800 * (i + 1);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastError;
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

async function createAnalysisProxy(videoPath: string, workDir: string): Promise<string> {
  const proxyPath = path.join(workDir, "analysis_proxy.mp4");
  if (fs.existsSync(proxyPath) && fs.statSync(proxyPath).size > 10000) {
    return proxyPath;
  }
  fs.mkdirSync(workDir, { recursive: true });
  await execFileAsync("ffmpeg", [
    "-y",
    "-i",
    videoPath,
    "-vf",
    "scale=360:-2",
    "-r",
    "5",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "32",
    "-c:a",
    "aac",
    "-b:a",
    "64k",
    "-ac",
    "1",
    proxyPath,
  ]);
  return proxyPath;
}

export async function analyzeShortsVideo(
  videoPath: string,
  workDir: string,
  durationSec: number,
  commentaryMode: CommentaryMode = "hybrid"
): Promise<VideoAnalysisResult> {
  const cachePath = path.join(workDir, `analysis_v3_${commentaryMode}.json`);
  if (fs.existsSync(cachePath)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cachePath, "utf8")) as VideoAnalysisResult;
      if (cached && typeof cached.shortsTitle === "string" && Array.isArray(cached.voiceoverCues)) {
        return cached;
      }
    } catch {
      // ignore corrupt cache
    }
  }

  const ai = getAiClient();
  const proxyPath = await createAnalysisProxy(videoPath, workDir);
  const videoBytes = fs.readFileSync(proxyPath);
  const base64Video = videoBytes.toString("base64");

  const modeInstruction =
    commentaryMode === "captions"
      ? "Generate voiceoverCues that read the most impactful on-screen captions/comments/action labels in crisp, punchy English male narration."
      : commentaryMode === "commentary"
      ? "Generate voiceoverCues as a high-retention viral YouTube Shorts male commentator reacting to the action, pacing, and climax without talking over loud key dialogue."
      : "Generate voiceoverCues using a smart hybrid: narrate key on-screen moments/comments (like attempt titles or milestone reveals) AND add punchy viral Shorts male commentary during transitions and the climax.";

  const prompt = `Analyze this YouTube Shorts video (total duration: ${durationSec.toFixed(2)} seconds).
This is creator content in the style of IShowSpeed / viral sports & reaction YouTube Shorts.

Tasks:
1. Write a catchy, high-retention YouTube Shorts title (\`shortsTitle\`, 45–85 characters, punchy hook + 2–3 relevant hashtags including #shorts) matching the clip's action and vibe.
2. Summarize the video storyline and identify the content mood.
3. Detect any channel watermark text visible on screen (e.g. "@DEAGZZZSHORTS") in \`detectedOldWatermark\`.
4. Extract key \`onScreenCaptions\` (important visible text overlays, attempt labels, timer results, or viral comment callouts) with \`startSec\` and \`endSec\`.
5. ${modeInstruction}
   Produce 3 to 4 well-spaced \`voiceoverCues\`, each short enough (5 to 12 words, 1.5s to 3.5s) to fit naturally without overlapping each other or drowning out the main punchlines. Keep \`startSec\` strictly >= 0 and \`endSec\` <= ${durationSec.toFixed(2)}.`;

  const response = await generateWithRetry(
    ai,
    ["gemini-4-hydrogen", "gemini-4-hydrogen", "gemini-3.1-flash-lite"],
    (model) => ({
      model,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: "video/mp4",
              data: base64Video,
            },
          },
          { text: prompt },
        ],
      },
      config: {
        systemInstruction:
          "You are an expert YouTube Shorts editor and voiceover director specializing in IShowSpeed and viral sports edits. Respond strictly with valid JSON matching the requested schema.",
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            shortsTitle: { type: Type.STRING },
            summary: { type: Type.STRING },
            contentMood: { type: Type.STRING },
            detectedOldWatermark: { type: Type.STRING },
            onScreenCaptions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  startSec: { type: Type.NUMBER },
                  endSec: { type: Type.NUMBER },
                  text: { type: Type.STRING },
                },
                required: ["startSec", "endSec", "text"],
              },
            },
            voiceoverCues: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  startSec: { type: Type.NUMBER },
                  endSec: { type: Type.NUMBER },
                  text: { type: Type.STRING },
                  style: { type: Type.STRING },
                  sourceType: { type: Type.STRING },
                },
                required: ["id", "startSec", "endSec", "text", "style", "sourceType"],
              },
            },
          },
          required: [
            "shortsTitle",
            "summary",
            "contentMood",
            "detectedOldWatermark",
            "onScreenCaptions",
            "voiceoverCues",
          ],
        },
      },
    })
  );

  const parsed = JSON.parse((response.text ?? "{}").trim()) as VideoAnalysisResult;
  parsed.shortsTitle = String(parsed.shortsTitle || "").trim();

  parsed.voiceoverCues = (parsed.voiceoverCues || [])
    .map((cue, idx) => ({
      ...cue,
      id: cue.id || `vo-${idx + 1}`,
      startSec: Math.max(0, Math.min(durationSec - 1, Number(cue.startSec) || 0)),
      endSec: Math.min(
        durationSec,
        Math.max((Number(cue.startSec) || 0) + 1.2, Number(cue.endSec) || 2.5)
      ),
      style: (["hype", "commentator", "whisper", "shocked"].includes(cue.style)
        ? cue.style
        : "commentator") as VoiceoverCue["style"],
      sourceType: (cue.sourceType === "caption" ? "caption" : "commentary") as VoiceoverCue["sourceType"],
    }))
    .sort((a, b) => a.startSec - b.startSec);

  try {
    fs.writeFileSync(cachePath, JSON.stringify(parsed));
  } catch {
    // ignore cache write failure
  }

  return parsed;
}

const VOICE_PERSONA_STYLE_PREFIX =
  "Consistent charismatic male YouTube Shorts sports commentator, crisp studio microphone presence, warm deep timbre";

function getStylePrompt(style: VoiceoverCue["style"]): string {
  switch (style) {
    case "hype":
      return `${VOICE_PERSONA_STYLE_PREFIX}, high-energy explosive excitement`;
    case "whisper":
      return `${VOICE_PERSONA_STYLE_PREFIX}, intense hushed suspenseful tone`;
    case "shocked":
      return `${VOICE_PERSONA_STYLE_PREFIX}, stunned disbelief and hype reaction`;
    default:
      return `${VOICE_PERSONA_STYLE_PREFIX}, confident fast-paced broadcast delivery`;
  }
}

export async function generateMaleVoiceover(
  text: string,
  voiceName: MaleVoiceName,
  style: VoiceoverCue["style"],
  outputWavPath: string
): Promise<{ durationSec: number }> {
  const ai = getAiClient();
  fs.mkdirSync(path.dirname(outputWavPath), { recursive: true });

  // Free TTS model with fallback to gemini-3.8-flash-tts if lite daily quota is reached
  const response = await generateWithRetry(
    ai,
    ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"],
    (model) => ({
      model,
      contents: [
        {
          role: "user",
          parts: [
            {
              text,
              speechMetadata: {
                style: getStylePrompt(style),
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName },
          },
        },
      },
    })
  );

  const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!base64Audio) {
    throw new Error("TTS model returned no audio data.");
  }

  const rawWavPath = outputWavPath.replace(/\.wav$/i, "_raw.wav");
  fs.writeFileSync(rawWavPath, Buffer.from(base64Audio, "base64"));

  try {
    return await normalizeVoiceoverWav(rawWavPath, outputWavPath, true);
  } finally {
    if (fs.existsSync(rawWavPath)) {
      try {
        fs.unlinkSync(rawWavPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}
