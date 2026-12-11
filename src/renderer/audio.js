// Microphone and system-audio capture at 16 kHz, cut into speech segments by a small
// energy-based voice-activity detector. Everything here stays on the machine: segments
// go to FRIDAY's main process, where Whisper transcribes them locally.

const WORKLET = `
class Tap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor('friday-tap', Tap);
`;
const workletUrl = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));

const RATE = 16000;
const FRAME = 320; // 20 ms

// Per mode: how long a pause ends a segment, and the longest segment.
const MODES = {
  standby: { hang: 35, max: 500 },
  barge: { hang: 18, max: 300 }, // while she speaks: a short pause is enough to hear "stop"
  command: { hang: 32, max: 1500 }, // 640 ms of silence ends a request
  meeting: { hang: 40, max: 1000 },
};

// How loud speech must be (RMS) before she listens: x the room's noise floor, and at least min.
export const SENSITIVITY = {
  normal: { mult: 3, min: 0.014 },
  high: { mult: 2.4, min: 0.008 },
  max: { mult: 2, min: 0.005 },
  ultra: { mult: 1.6, min: 0.0015 },
};

export class Segmenter {
  constructor(source, onSegment, onLevel, onSpeech) {
    this.source = source;
    this.onSegment = onSegment;
    this.onLevel = onLevel;
    this.onSpeech = onSpeech; // (true) when speech starts, (false) when the segment ends
    this.sens = SENSITIVITY.high;
    this.mode = 'standby';
    this.floor = 0.002;
    this.pending = new Float32Array(0);
    this.preroll = [];
    this.frames = [];
    this.inSpeech = false;
    this.loud = 0;
    this.quiet = 0;
    this.voiced = 0;
  }

  setSensitivity(level) {
    this.sens = SENSITIVITY[level] || SENSITIVITY.high;
  }

  setMode(mode) {
    if (this.mode === mode) return;
    this.mode = mode;
  }

  push(chunk) {
    const merged = new Float32Array(this.pending.length + chunk.length);
    merged.set(this.pending);
    merged.set(chunk, this.pending.length);
    let i = 0;
    for (; i + FRAME <= merged.length; i += FRAME) this.#frame(merged.subarray(i, i + FRAME));
    this.pending = merged.slice(i);
  }

  #frame(f) {
    let sum = 0;
    for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
    const rms = Math.sqrt(sum / f.length);
    this.onLevel?.(rms);
    const threshold = Math.max(this.floor * this.sens.mult, this.sens.min);
    const speech = rms > threshold;
    const frame = Float32Array.from(f);
    const { hang, max } = MODES[this.mode] || MODES.standby;

    if (!this.inSpeech) {
      // The room's noise level: follows a quieter room quickly, a louder one slowly.
      const k = rms < this.floor ? 0.08 : 0.004;
      this.floor = Math.min(0.05, Math.max(0.0008, this.floor * (1 - k) + rms * k));
      this.preroll.push(frame);
      if (this.preroll.length > 15) this.preroll.shift();
      this.loud = speech ? this.loud + 1 : 0;
      if (this.loud >= 3) {
        this.inSpeech = true;
        this.frames = [...this.preroll];
        this.preroll = [];
        this.quiet = 0;
        this.voiced = this.loud;
        this.onSpeech?.(true);
      }
      return;
    }
    this.frames.push(frame);
    if (speech) {
      this.quiet = 0;
      this.voiced++;
    } else this.quiet++;
    if (this.quiet >= hang || this.frames.length >= max) this.#emit();
  }

  #emit() {
    const frames = this.frames;
    const voiced = this.voiced;
    this.inSpeech = false;
    this.frames = [];
    this.loud = 0;
    this.voiced = 0;
    this.onSpeech?.(false);
    if (voiced < 9) return; // under ~180 ms of voice: a click or a cough
    const pcm = new Float32Array(frames.length * FRAME);
    frames.forEach((fr, k) => pcm.set(fr, k * FRAME));
    this.onSegment({ pcm, source: this.source, purpose: this.mode, seconds: pcm.length / RATE });
  }
}

export async function openCapture(stream, segmenter) {
  const ctx = new AudioContext({ sampleRate: RATE });
  await ctx.audioWorklet.addModule(workletUrl);
  const src = ctx.createMediaStreamSource(stream);
  const tap = new AudioWorkletNode(ctx, 'friday-tap');
  tap.port.onmessage = (e) => segmenter.push(e.data);
  src.connect(tap);
  // The tap must reach a destination to run; a muted gain keeps it silent.
  const mute = ctx.createGain();
  mute.gain.value = 0;
  tap.connect(mute).connect(ctx.destination);
  return {
    close: async () => {
      stream.getTracks().forEach((t) => t.stop());
      await ctx.close().catch(() => {});
    },
  };
}

export async function micStream(deviceId) {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: deviceId && deviceId !== 'default' ? { exact: deviceId } : undefined,
      echoCancellation: true, // FRIDAY should not hear herself
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  });
}

// The whole system's sound (the other meeting participants). macOS asks for Screen Recording once.
export async function systemStream() {
  const stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
  stream.getVideoTracks().forEach((t) => {
    t.stop();
    stream.removeTrack(t);
  });
  if (!stream.getAudioTracks().length) throw new Error('No system audio track was granted.');
  return stream;
}
