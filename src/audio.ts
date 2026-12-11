// All sounds are synthesised with Web Audio; there are no audio files.
let ctx: AudioContext | null = null;
let master: GainNode;
let noiseBuffer: AudioBuffer;
let muted = false;

export function unlock(): void {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.7;
    const limiter = ctx.createDynamicsCompressor();
    master.connect(limiter).connect(ctx.destination);
    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
    const d = noiseBuffer.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') void ctx.resume();
}

export function setMuted(value: boolean): void {
  muted = value;
  if (ctx) master.gain.value = muted ? 0 : 0.7;
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);

function envelope(at: number, peak: number, attack: number, length: number): GainNode {
  const g = ctx!.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(peak, at + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, at + length);
  g.connect(master);
  return g;
}

function noise(delay: number, length: number, peak: number, type: BiquadFilterType, from: number, to: number, attack = 0.004, q = 1): void {
  if (!ctx) return;
  const at = ctx.currentTime + delay;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(from, at);
  f.frequency.exponentialRampToValueAtTime(to, at + length);
  src.connect(f).connect(envelope(at, peak, attack, length));
  src.start(at, rand(0, 1));
  src.stop(at + length + 0.05);
}

function tone(delay: number, length: number, peak: number, from: number, to = from, type: OscillatorType = 'sine'): void {
  if (!ctx) return;
  const at = ctx.currentTime + delay;
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(from, at);
  o.frequency.exponentialRampToValueAtTime(to, at + length);
  o.connect(envelope(at, peak, 0.004, length));
  o.start(at);
  o.stop(at + length + 0.05);
}

export function chip(): void {
  const pitch = rand(0.85, 1.2);
  noise(0, 0.09, 0.5, 'bandpass', 3200 * pitch, 1500 * pitch, 0.002, 1.2);
  tone(0, 0.13, 0.12, 2100 * pitch, 2000 * pitch);
  tone(0, 0.07, 0.07, 3350 * pitch);
}

export function crack(): void {
  noise(0, 0.12, 0.9, 'highpass', 1800, 900, 0.001);
  noise(0.015, 0.4, 0.7, 'lowpass', 1400, 120);
  tone(0, 0.28, 0.5, 190, 55, 'triangle');
  tone(0.02, 0.2, 0.1, 1330, 1100, 'square');
}

export function restore(length: number): void {
  noise(0, length, 0.28, 'bandpass', 300, 3400, length * 0.92, 2);
  for (const [i, f] of [1047, 1568, 2093].entries()) tone(length + i * 0.012, 0.8 - i * 0.15, 0.13 - i * 0.03, f);
  noise(length, 0.05, 0.3, 'bandpass', 2500, 2000);
}

export function unrewind(): void {
  noise(0, 0.14, 0.12, 'bandpass', 500, 2600, 0.11, 2);
  tone(0.12, 0.09, 0.05, rand(900, 1300));
}

export function collapse(): void {
  noise(0, 2.4, 0.9, 'lowpass', 700, 50, 0.03);
  tone(0, 1.8, 0.55, 75, 28, 'triangle');
  for (let i = 0; i < 18; i++) noise(rand(0.05, 1.5), rand(0.08, 0.2), rand(0.15, 0.5), 'bandpass', rand(300, 2400), 200);
}

export function swell(length: number): void {
  noise(0, length, 0.55, 'lowpass', 90, 3000, length * 0.95);
  tone(0, length, 0.2, 40, 220, 'triangle');
  for (const [i, f] of [523, 659, 784, 1047].entries()) tone(length + i * 0.07, 1.6, 0.12, f);
}

export function unveil(): void {
  for (const [i, f] of [392, 523, 659, 784].entries()) tone(i * 0.16, 2.2, 0.1, f);
}
