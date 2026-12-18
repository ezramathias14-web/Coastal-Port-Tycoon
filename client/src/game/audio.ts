// Synthesized harbor ambience with WebAudio — no audio files needed.
// Ocean: looping filtered noise with a slow swell LFO. Gulls: occasional
// descending chirps. UI / construction / sale / notification: short blips.
// Starts only after the first user interaction (browser autoplay policy).

export class HarborAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private gullTimer: number | null = null;
  volume = 0.6;
  muted = false;

  start() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") void this.ctx.resume();
      return;
    }
    try {
      this.ctx = new AudioContext();
    } catch {
      return;
    }
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume * 0.5;
    this.master.connect(ctx.destination);

    // ocean noise
    const len = ctx.sampleRate * 3;
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02; // pinkish
      data[i] = last * 3.2;
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 420;
    const oceanGain = ctx.createGain();
    oceanGain.gain.value = 0.5;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.09;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.22;
    lfo.connect(lfoGain);
    lfoGain.connect(oceanGain.gain);
    src.connect(filter).connect(oceanGain).connect(this.master);
    src.start();
    lfo.start();

    const scheduleGull = () => {
      this.gullTimer = window.setTimeout(() => {
        this.gull();
        scheduleGull();
      }, 5000 + Math.random() * 11000);
    };
    scheduleGull();
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.muted ? 0 : v * 0.5, this.ctx.currentTime, 0.1);
    }
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.setVolume(this.volume);
  }

  private blip(freqA: number, freqB: number, dur: number, gain = 0.16, type: OscillatorType = "sine") {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqA, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, freqB), ctx.currentTime + dur);
    g.gain.setValueAtTime(gain, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
    osc.connect(g).connect(this.master);
    osc.start();
    osc.stop(ctx.currentTime + dur);
  }

  private gull() {
    if (!this.ctx || this.muted) return;
    this.blip(1250, 880, 0.22, 0.045, "sine");
    window.setTimeout(() => this.blip(1180, 820, 0.18, 0.035, "sine"), 260);
  }

  /** Low two-tone boat horn when a vessel reaches the dock. */
  horn() {
    if (!this.ctx || this.muted) return;
    this.blip(196, 185, 0.55, 0.12, "triangle");
    window.setTimeout(() => this.blip(147, 140, 0.7, 0.1, "triangle"), 120);
  }

  /** Rising arpeggio for a completed building upgrade. */
  upgrade() {
    this.blip(523, 523, 0.09, 0.1, "triangle");
    window.setTimeout(() => this.blip(659, 659, 0.09, 0.1, "triangle"), 80);
    window.setTimeout(() => this.blip(784, 880, 0.14, 0.11, "triangle"), 160);
  }

  /** Soft chime when a new day begins. */
  dayChime() {
    this.blip(587, 587, 0.12, 0.07, "sine");
    window.setTimeout(() => this.blip(880, 880, 0.16, 0.07, "sine"), 130);
  }

  click() { this.blip(660, 520, 0.06, 0.08, "triangle"); }
  construct() {
    this.blip(140, 70, 0.16, 0.22, "square");
    window.setTimeout(() => this.blip(190, 90, 0.12, 0.16, "square"), 90);
  }
  demolish() { this.blip(220, 55, 0.3, 0.2, "sawtooth"); }
  sale() { this.blip(880, 1320, 0.09, 0.07, "triangle"); }
  notify() { this.blip(740, 990, 0.12, 0.09, "sine"); }
  error() { this.blip(220, 180, 0.14, 0.1, "square"); }

  dispose() {
    if (this.gullTimer) window.clearTimeout(this.gullTimer);
    if (this.ctx) void this.ctx.close();
    this.ctx = null;
  }
}
