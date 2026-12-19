export interface MeterSmoothing {
  /** Time constants and peak hold in milliseconds. */
  peakAttack?: number;
  peakHold?: number;
  peakRelease?: number;
  rmsAttack?: number;
  rmsRelease?: number;
}

export interface Levels {
  peakDB: number;
  rmsDB: number;
}

function approach(from: number, to: number, elapsed: number, ms: number) {
  if (elapsed <= 0) return from;
  const next = ms > 0 && Number.isFinite(ms) ? to + (from - to) * Math.exp(-elapsed / ms) : to;
  return Math.abs(next - to) < 0.01 ? to : next;
}
const clamp = (db: number) => (Number.isFinite(db) ? Math.max(-90, Math.min(0, db)) : -90);

export class MeterMotion {
  private peak: number;
  private rms: number;
  private held: number;
  private until?: number;
  constructor(
    levels: Levels,
    private last: number,
  ) {
    this.held = this.peak = clamp(levels.peakDB);
    this.rms = clamp(levels.rmsDB);
  }

  advance(raw: Levels, now: number, options: MeterSmoothing = {}) {
    const { peakAttack = 10, peakHold = 150, peakRelease = 300, rmsAttack = 80, rmsRelease = 450 } = options;
    const peak = clamp(raw.peakDB);
    const rms = clamp(raw.rmsDB);
    const dt = Math.max(0, now - this.last);
    this.until ??= this.last + Math.max(0, peakHold);
    if (peak >= this.held || (now >= this.until && peak >= this.peak)) {
      this.held = peak;
      this.until = now + Math.max(0, peakHold);
    }
    const heldTime = Math.max(0, Math.min(dt, this.until - this.last));
    this.peak = approach(this.peak, this.held, heldTime, peakAttack);
    this.peak = approach(this.peak, peak, dt - heldTime, peak > this.peak ? peakAttack : peakRelease);
    this.rms = approach(this.rms, rms, dt, rms > this.rms ? rmsAttack : rmsRelease);
    this.last = now;
    return { peakDB: this.peak, rmsDB: this.rms, settled: this.peak === peak && this.rms === rms };
  }
}
