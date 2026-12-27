export class SoundEngine {
  private ctx: AudioContext | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private enabled = true;
  private initialized = false;
  private ratchetAcc = 0;

  unlock() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      this.ctx = ctx;

      // White noise buffer for aerodynamic wind rush
      const len = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

      const noise = ctx.createBufferSource();
      noise.buffer = buf;
      noise.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 320;
      filter.Q.value = 0.9;

      const gain = ctx.createGain();
      gain.gain.value = 0;

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      noise.start();

      this.windFilter = filter;
      this.windGain = gain;
      this.initialized = true;
    } catch {
      // Audio unavailable
    }
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (!on && this.windGain && this.ctx) {
      this.windGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  ringBell() {
    if (!this.enabled) return;
    this.unlock();
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    // Double classic "따르릉!" bicycle bell
    for (const delay of [0, 0.11]) {
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const gain = ctx.createGain();
      osc1.type = 'sine';
      osc2.type = 'sine';
      osc1.frequency.setValueAtTime(1920, now + delay);
      osc2.frequency.setValueAtTime(3840, now + delay);
      gain.gain.setValueAtTime(0.001, now + delay);
      gain.gain.exponentialRampToValueAtTime(0.14, now + delay + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + delay + 0.55);
      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(ctx.destination);
      osc1.start(now + delay);
      osc2.start(now + delay);
      osc1.stop(now + delay + 0.6);
      osc2.stop(now + delay + 0.6);
    }
  }

  update(dt: number, speedMs: number, mode: 'bicycle' | 'flight', coasting: boolean, boost: boolean) {
    if (!this.initialized || !this.ctx || !this.windGain || !this.windFilter) return;
    if (!this.enabled) {
      this.windGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
      return;
    }

    const now = this.ctx.currentTime;
    const maxRef = mode === 'flight' ? 85 : 22;
    const norm = Math.min(1, speedMs / maxRef);
    const targetGain = mode === 'flight'
      ? 0.015 + norm * (boost ? 0.12 : 0.075)
      : norm * 0.048;
    const targetFreq = mode === 'flight'
      ? 260 + norm * (boost ? 1400 : 880)
      : 220 + norm * 650;

    this.windGain.gain.setTargetAtTime(targetGain, now, 0.08);
    this.windFilter.frequency.setTargetAtTime(targetFreq, now, 0.08);

    // Subtle crisp road-bike freehub ratchet clicks when coasting fast!
    if (mode === 'bicycle' && coasting && speedMs > 3.5) {
      const clickRate = Math.min(28, 6 + speedMs * 1.4);
      this.ratchetAcc += dt * clickRate;
      if (this.ratchetAcc >= 1) {
        this.ratchetAcc -= Math.floor(this.ratchetAcc);
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(1450, now);
        g.gain.setValueAtTime(0.018, now);
        g.gain.exponentialRampToValueAtTime(0.0005, now + 0.012);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.014);
      }
    }
  }
}
