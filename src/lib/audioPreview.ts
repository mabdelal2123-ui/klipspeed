import type { VoiceoverCue } from "../types.ts";
import { apiUrl } from "./api.ts";

/**
 * Synchronized Web Audio preview controller.
 * Keeps the original video audio (with automatic ducking during narration)
 * and AI male voiceover clips locked to the HTML5 <video> clock.
 */
export class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private originalBuffer: AudioBuffer | null = null;
  private voBuffers = new Map<string, AudioBuffer>();

  private originalSource: AudioBufferSourceNode | null = null;
  private activeVoSources = new Set<AudioBufferSourceNode>();

  private originalGain: GainNode | null = null;
  private voMasterGain: GainNode | null = null;

  private isPlaying = false;
  private currentTime = 0;
  private rafId: number | null = null;
  private triggeredVoIds = new Set<string>();
  private getVideoTimeFn: (() => number) | null = null;

  // Mix settings
  public originalAudioVolume = 0.85;
  public voiceoverCues: VoiceoverCue[] = [];
  public enableVoiceover = true;
  public voiceoverVolume = 1.5;
  public abCompareOriginal = false;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.originalGain = this.ctx.createGain();
      this.voMasterGain = this.ctx.createGain();

      this.originalGain.connect(this.ctx.destination);
      this.voMasterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  async loadOriginalAudio(url: string): Promise<void> {
    const ctx = this.ensureContext();
    const res = await fetch(apiUrl(url));
    if (!res.ok) throw new Error("Failed to load video audio");
    const arr = await res.arrayBuffer();
    this.originalBuffer = await ctx.decodeAudioData(arr);
    if (this.isPlaying && this.getVideoTimeFn) {
      this.startOriginalSource(this.getVideoTimeFn());
    }
  }

  async preloadVoiceovers(cues: VoiceoverCue[]): Promise<void> {
    const ctx = this.ensureContext();
    await Promise.all(
      cues.map(async (cue) => {
        if (!cue.audioUrl || this.voBuffers.has(cue.audioUrl)) return;
        try {
          const res = await fetch(apiUrl(cue.audioUrl));
          if (!res.ok) return;
          const arr = await res.arrayBuffer();
          const decoded = await ctx.decodeAudioData(arr);
          this.voBuffers.set(cue.audioUrl, decoded);
        } catch {
          // Ignore transient decode failure
        }
      })
    );
  }

  private hasActiveVoiceoverAt(t: number): boolean {
    if (!this.enableVoiceover) return false;
    return this.voiceoverCues.some((c) => {
      if (!c.audioUrl) return false;
      const dur = c.actualDurationSec || Math.max(1.5, c.endSec - c.startSec);
      return t >= c.startSec - 0.1 && t <= c.startSec + dur + 0.15;
    });
  }

  private computeDynamicOriginalGain(t: number): number {
    if (this.abCompareOriginal) return 1.0;
    if (this.originalAudioVolume <= 0) return 0;
    if (this.hasActiveVoiceoverAt(t)) {
      return this.originalAudioVolume * 0.38;
    }
    return this.originalAudioVolume;
  }

  private startOriginalSource(atTimeSec: number): void {
    try {
      this.originalSource?.stop();
    } catch {
      // ignore
    }
    this.originalSource = null;
    if (!this.ctx || !this.originalBuffer || !this.originalGain) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.originalBuffer;
    src.connect(this.originalGain);
    const offset = Math.min(
      Math.max(0, atTimeSec),
      Math.max(0, this.originalBuffer.duration - 0.05)
    );
    src.start(now, offset);
    this.originalSource = src;
    this.originalGain.gain.setValueAtTime(this.computeDynamicOriginalGain(atTimeSec), now);
  }

  start(atTimeSec: number, getVideoTime: () => number): void {
    this.stopSources();
    const ctx = this.ensureContext();
    this.isPlaying = true;
    this.currentTime = Math.max(0, atTimeSec);
    this.getVideoTimeFn = getVideoTime;
    this.triggeredVoIds.clear();

    const now = ctx.currentTime;

    this.startOriginalSource(this.currentTime);

    if (this.voMasterGain) {
      this.voMasterGain.gain.setValueAtTime(
        this.abCompareOriginal || !this.enableVoiceover ? 0 : this.voiceoverVolume,
        now
      );
    }

    const tick = () => {
      if (!this.isPlaying || !this.ctx) return;
      const vt = getVideoTime();
      this.currentTime = vt;
      const tNow = this.ctx.currentTime;

      if (this.originalGain) {
        this.originalGain.gain.setTargetAtTime(this.computeDynamicOriginalGain(vt), tNow, 0.04);
      }
      if (this.voMasterGain) {
        this.voMasterGain.gain.setTargetAtTime(
          this.abCompareOriginal || !this.enableVoiceover ? 0 : this.voiceoverVolume,
          tNow,
          0.04
        );
      }

      if (!this.abCompareOriginal && this.enableVoiceover && this.voMasterGain) {
        for (const cue of this.voiceoverCues) {
          if (!cue.audioUrl || this.triggeredVoIds.has(cue.id)) continue;
          if (vt >= cue.startSec && vt < cue.startSec + 0.35) {
            const buf = this.voBuffers.get(cue.audioUrl);
            if (buf) {
              this.triggeredVoIds.add(cue.id);
              const voSrc = this.ctx.createBufferSource();
              voSrc.buffer = buf;
              voSrc.connect(this.voMasterGain);
              const offset = Math.max(0, vt - cue.startSec);
              voSrc.start(tNow, offset);
              this.activeVoSources.add(voSrc);
              voSrc.onended = () => this.activeVoSources.delete(voSrc);
            }
          }
        }
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  stop(): void {
    this.isPlaying = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.stopSources();
  }

  private stopSources(): void {
    try {
      this.originalSource?.stop();
    } catch {
      // ignore
    }
    this.originalSource = null;
    for (const s of this.activeVoSources) {
      try {
        s.stop();
      } catch {
        // ignore
      }
    }
    this.activeVoSources.clear();
  }

  dispose(): void {
    this.stop();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
