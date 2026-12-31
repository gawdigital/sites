// Synthesises the placeholder sound samples of the before/after players into `src/lib/audio`: a short tune of our
// own, every sound computed here, so nobody else has any rights to it. Real recordings replace the files before the
// launch (README, "Owner steps"). Needs ffmpeg. In `packages/gawstudio`: `bun scripts/samples.ts`.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const RATE = 44_100;
const BEAT = 0.5; // 120 bpm
const LENGTH = 18 * RATE; // eight bars, a last chord and its tail

type Mono = Float64Array;
type Stereo = readonly [Mono, Mono];

const mono = (): Mono => new Float64Array(LENGTH);
const db = (value: number) => 10 ** (value / 20);
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** Noise that is the same on every run, so the files are too. */
let seed = 1;
const noise = () => {
  seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
  return seed / 2 ** 31 - 1;
};

/** Adds a sound, given by its value `t` seconds after its start, to a track. */
function add(track: Mono, start: number, seconds: number, sound: (t: number) => number) {
  const from = Math.round(start * RATE);
  const to = Math.min(LENGTH, from + Math.round(seconds * RATE));
  for (let i = from; i < to; i++) track[i]! += sound((i - from) / RATE) * Math.min(1, (to - i) / 200);
}

// The instruments.

/** A plucked string (Karplus and Strong's): a burst of noise circling in a damped delay line. */
function pluck(track: Mono, start: number, note: number, volume: number, seconds = 2.4) {
  const period = RATE / hz(note) - 0.5;
  const size = Math.floor(period) + 2;
  const line = new Float64Array(size);
  let last = 0;
  for (let i = 0; i < size; i++) line[i] = last = 0.55 * last + 0.45 * noise();
  let at = 0;
  const read = (back: number) => line[(at - back + 2 * size) % size]!;
  const whole = Math.floor(period);
  let previous = 0;
  add(track, start, seconds, () => {
    const value = read(whole) + (period - whole) * (read(whole + 1) - read(whole));
    line[at] = 0.4985 * (value + previous);
    previous = value;
    at = (at + 1) % size;
    return value * volume * 3;
  });
}

const sine = (frequency: number, t: number) => Math.sin(2 * Math.PI * frequency * t);

const kick = (track: Mono, start: number) =>
  add(track, start, 0.35, (t) => Math.sin(2 * Math.PI * (48 * t + 3.2 * (1 - Math.exp(-t * 32)))) * Math.exp(-t * 11));
const snare = (track: Mono, start: number) =>
  add(track, start, 0.25, (t) => 0.5 * sine(185, t) * Math.exp(-t * 28) + 0.5 * noise() * Math.exp(-t * 19));
const hat = (track: Mono, start: number, volume: number) =>
  add(track, start, 0.09, (t) => volume * noise() * Math.exp(-t * 60));
const bass = (track: Mono, start: number, note: number, seconds: number) =>
  add(track, start, seconds, (t) => Math.tanh(1.6 * (sine(hz(note), t) + 0.35 * sine(2 * hz(note), t))) * Math.min(1, t * 200) * Math.exp(-t * 1.8));
/** An electric piano: a sine bent by another, less and less as it fades. */
const keys = (track: Mono, start: number, note: number, seconds: number) =>
  add(track, start, seconds, (t) => Math.sin(2 * Math.PI * hz(note) * t + 1.4 * Math.exp(-t * 3) * sine(hz(note), t)) * Math.min(1, t * 120) * Math.exp(-t * 1.3) * 0.3);
const lead = (track: Mono, start: number, note: number, seconds: number) =>
  add(track, start, seconds, (t) => {
    const phase = 2 * Math.PI * hz(note) * t + 0.12 * Math.min(1, t * 2) * sine(5.2, t);
    return (Math.sin(phase) + 0.4 * Math.sin(2 * phase) + 0.22 * Math.sin(3 * phase)) * Math.min(1, t * 40) * Math.min(1, (seconds - t) * 12) * 0.5;
  });

// The effects.

type Shape = 'low' | 'high' | 'peak' | 'treble';

/** A second-order filter (R. Bristow-Johnson's cookbook): low pass, high pass, a bell, or a treble shelf. */
function filter(input: Mono, shape: Shape, frequency: number, gain = 0, q = 0.707): Mono {
  const w = (2 * Math.PI * frequency) / RATE;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const a = 10 ** (gain / 40);
  const s = 2 * Math.sqrt(a) * alpha;
  const [b0, b1, b2, a0, a1, a2] = {
    low: [(1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha],
    high: [(1 + cos) / 2, -1 - cos, (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha],
    peak: [1 + alpha * a, -2 * cos, 1 - alpha * a, 1 + alpha / a, -2 * cos, 1 - alpha / a],
    treble: [
      a * (a + 1 + (a - 1) * cos + s),
      -2 * a * (a - 1 + (a + 1) * cos),
      a * (a + 1 + (a - 1) * cos - s),
      a + 1 - (a - 1) * cos + s,
      2 * (a - 1 - (a + 1) * cos),
      a + 1 - (a - 1) * cos - s,
    ],
  }[shape] as [number, number, number, number, number, number];
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  return input.map((x) => {
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    [x2, x1, y2, y1] = [x1, x, y1, y];
    return y;
  });
}

/** Turns down what is above the threshold (in dB), both channels alike. */
function compress([left, right]: Stereo, threshold: number, ratio: number, release = 0.15): Stereo {
  const [l, r] = [mono(), mono()];
  let level = 0;
  for (let i = 0; i < LENGTH; i++) {
    const now = Math.max(Math.abs(left[i]!), Math.abs(right[i]!));
    level += (now - level) * (1 - Math.exp(-1 / (RATE * (now > level ? 0.004 : release))));
    const over = 20 * Math.log10(level + 1e-9) - threshold;
    const gain = over > 0 ? db(over / ratio - over) : 1;
    l[i] = left[i]! * gain;
    r[i] = right[i]! * gain;
  }
  return [l, r];
}

/** A small room (Schroeder's reverb): parallel echoes, blurred; the right side's are a little longer. */
function room(input: Mono, seconds: number): Stereo {
  const side = (spread: number): Mono => {
    const out = mono();
    for (const size of [1557, 1617, 1491, 1422, 1277, 1356].map((s) => s + spread)) {
      const echo = mono();
      const feedback = 10 ** ((-3 * size) / (RATE * seconds));
      for (let i = size, damp = 0; i < LENGTH; i++) {
        damp += (echo[i - size]! - damp) * 0.65;
        echo[i] = input[i - size]! + feedback * damp;
        out[i]! += echo[i]! / 6;
      }
    }
    for (const size of [225, 556, 441].map((s) => s + spread)) {
      const before = out.slice();
      for (let i = size; i < LENGTH; i++) out[i] = 0.5 * out[i - size]! + before[i - size]! - 0.5 * before[i]!;
    }
    return filter(out, 'high', 250);
  };
  return [side(0), side(23)];
}

/** Sums tracks, each with its level in dB and its place from -1 (left) to 1 (right). */
function sum(...tracks: [track: Mono | Stereo, level: number, pan?: number][]): Stereo {
  const [l, r] = [mono(), mono()];
  for (const [track, level, pan = 0] of tracks) {
    const [a, b] = track instanceof Float64Array ? [track, track] : track;
    for (let i = 0; i < LENGTH; i++) {
      l[i]! += a[i]! * db(level) * Math.min(1, 1 - pan);
      r[i]! += b[i]! * db(level) * Math.min(1, 1 + pan);
    }
  }
  return [l, r];
}

const both = ([l, r]: Stereo, effect: (track: Mono) => Mono): Stereo => [effect(l), effect(r)];

/** Brings the whole to an average level (RMS, dBFS), its peaks rounded off below full scale. */
function level(stereo: Stereo, target: number): Stereo {
  const power = stereo.reduce((all, track) => all + track.reduce((p, x) => p + x * x, 0), 0) / (2 * LENGTH);
  const gain = db(target) / Math.sqrt(power);
  const [knee, top] = [0.36, 0.56]; // well below: MP3 overshoots
  return both(stereo, (track) =>
    track.map((x) => {
      const y = Math.abs(x * gain);
      return Math.sign(x) * (y < knee ? y : knee + (top - knee) * Math.tanh((y - knee) / (top - knee)));
    }),
  );
}

// The tune: eight bars in A minor and the chord it ends on.
const CHORDS = [
  [45, 57, 60, 64, 67],
  [41, 57, 60, 64, 69],
  [48, 55, 60, 64, 67],
  [43, 55, 59, 62, 67],
  [45, 57, 60, 64, 67],
  [41, 57, 60, 65, 69],
  [38, 57, 62, 65, 69],
  [40, 56, 59, 64, 68],
] as const;
const PATTERN = [0, 2, 3, 4, 3, 2, 4, 3];
const MELODY: [beat: number, note: number, beats: number][] = [
  [8, 76, 1.5], [9.5, 74, 0.5], [10, 72, 1], [11, 74, 1], [12, 71, 2.5], [15, 67, 1],
  [16, 69, 1.5], [17.5, 72, 0.5], [18, 76, 2], [20, 77, 1.5], [21.5, 76, 0.5], [22, 72, 2],
  [24, 74, 1.5], [25.5, 77, 0.5], [26, 81, 2], [28, 80, 1.5], [29.5, 76, 0.5], [30, 71, 1.8], [32, 69, 3],
];

const t = { kick: mono(), snare: mono(), hat: mono(), bass: mono(), keys: mono(), guitar: mono(), lead: mono() };
CHORDS.forEach((chord, bar) => {
  const at = bar * 4 * BEAT;
  for (const beat of [0, 1.5, 2]) kick(t.kick, at + beat * BEAT);
  for (const beat of [1, 3]) snare(t.snare, at + beat * BEAT);
  for (let i = 0; i < 8; i++) {
    hat(t.hat, at + (i * BEAT) / 2, i % 2 ? 0.55 : 0.3);
    const string = PATTERN[i]!;
    // The player's hand is uneven: that is for the processing to even out.
    pluck(t.guitar, at + (i * BEAT) / 2, chord[string]!, [1, 0.5, 0.65, 0.95, 0.4, 0.55, 0.8, 0.45][i]!);
  }
  for (const [beat, beats] of [[0, 1.4], [1.5, 0.5], [2, 1.5], [3.5, 0.5]] as const) bass(t.bass, at + beat * BEAT, chord[0] - (chord[0] > 44 ? 12 : 0), beats * BEAT);
  for (const note of chord.slice(1)) keys(t.keys, at, note, 4 * BEAT);
});
const END = 32 * BEAT;
kick(t.kick, END);
bass(t.bass, END, 33, 1.9);
for (const note of [57, 60, 64, 69]) keys(t.keys, END, note, 1.9);
[45, 52, 57, 60, 64, 69].forEach((note, i) => pluck(t.guitar, END + i * 0.02, note, 0.8, 1.8));
for (const [beat, note, beats] of MELODY) lead(t.lead, beat * BEAT, note, beats * BEAT);
t.hat = filter(t.hat, 'high', 6500);
t.snare = filter(t.snare, 'high', 150);

// Recording: the guitar alone. As it was recorded: hum, hiss, a boxy room and a dull microphone.
const hum = mono();
add(hum, 0, LENGTH / RATE, (s) => sine(50, s) + 0.6 * sine(100, s) + 0.35 * sine(150, s) + 0.2 * sine(250, s));
const hiss = filter(mono().map(noise), 'high', 1500);
const boxy = filter(filter(t.guitar, 'peak', 320, 9, 1.2), 'treble', 3500, -9);
const take = level(sum([boxy, 0], [hum, -31], [hiss, -36]), -23);
const clean = filter(filter(filter(t.guitar, 'high', 75), 'peak', 320, -3, 1), 'treble', 4500, 5);
const played = level(sum([compress([clean, clean], -22, 3), 0], [room(clean, 1.3), -13]), -21);

// Mix: as the tracks come, dry, in the middle, the drums and the bass over everything; then balanced and placed.
const raw = level(sum([t.kick, 1], [t.snare, 1], [t.hat, 0], [t.bass, 1], [t.keys, -16], [t.guitar, -15], [t.lead, -21]), -20);
const drums = compress(sum([t.kick, -3], [t.snare, -8], [t.hat, -19, 0.25]), -16, 3);
const guitar = filter(filter(t.guitar, 'high', 140), 'treble', 4000, 5);
const send = sum([t.snare, -14], [t.keys, -8], [guitar, -6], [t.lead, -9])[0];
const mix = level(
  compress(sum([drums, 0], [filter(t.bass, 'peak', 90, -2), -8], [filter(t.keys, 'high', 180), -4, -0.35], [guitar, -1, 0.45], [t.lead, -9], [room(send, 1.6), -5]), -14, 2),
  -20,
);

// Mastering: that same mix, quieter and duller; then brighter, denser and louder.
const unmastered = level(both(mix, (x) => filter(x, 'treble', 3500, -4)), -25);
const bright = both(mix, (x) => filter(filter(filter(x, 'high', 30), 'peak', 280, -2, 0.9), 'treble', 5000, 5));
const mastered = level(compress(bright, -20, 2.2, 0.08), -16);

const FILES: Record<string, Stereo> = {
  'recording-before': take,
  'recording-after': played,
  'mix-before': raw,
  'mix-after': mix,
  'mastering-before': unmastered,
  'mastering-after': mastered,
};

const work = await mkdtemp(join(tmpdir(), 'samples-'));
for (const [name, [left, right]] of Object.entries(FILES)) {
  const samples = new Float32Array(2 * LENGTH);
  for (let i = 0; i < LENGTH; i++) samples.set([left[i]!, right[i]!], 2 * i);
  const pcm = join(work, `${name}.f32`);
  await Bun.write(pcm, samples);
  // One encoder and one bit rate for both of a pair, so what the format adds at the start is the same in both.
  const run = Bun.spawnSync(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', `${RATE}`, '-ac', '2', '-i', pcm, '-c:a', 'libmp3lame', '-b:a', '160k', '-map_metadata', '-1', join(import.meta.dir, `../src/lib/audio/${name}.mp3`)]);
  if (!run.success) throw new Error(run.stderr.toString());
}
await rm(work, { recursive: true });
