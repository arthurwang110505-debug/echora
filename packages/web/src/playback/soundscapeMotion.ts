import type { AudioBandLevels } from './audioBands';

// src/playback/soundscapeMotion.ts
//
// The maths behind the lyric-less soundscape stage, kept out of the component so it can be
// tested without a DOM or an AudioContext.
//
// The stage used to read `displayedTime` on every React render and derive 19 bar heights from
// three bands. That clock only moves at `timeupdate` speed (~4 Hz), so the bars stepped while
// the CSS bars underneath them animated at 60 fps - two motions fighting each other. The stage
// now runs one requestAnimationFrame loop that samples the analyser itself; these functions
// turn those samples into a smooth spectrum, a beat envelope and a waveform path.

export const SOUNDSCAPE_RESTING_BANDS: AudioBandLevels = {
  bass: 0.02,
  lowMid: 0.015,
  mid: 0.015,
  vocal: 0.015,
  treble: 0.01,
};

const clamp01 = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

/**
 * Frame-rate independent exponential smoothing.
 *
 * Rising levels are followed quickly (so a kick drum lands on the frame it happens) and falling
 * ones slowly (so the stage settles instead of flickering). `deltaSeconds` is clamped because a
 * backgrounded tab hands the loop a multi-second jump, which would otherwise teleport the scene.
 */
export const smoothAudioBands = (
  previous: AudioBandLevels,
  target: AudioBandLevels,
  deltaSeconds: number,
  options: { attack?: number; release?: number } = {},
): AudioBandLevels => {
  const attack = options.attack ?? 0.055;
  const release = options.release ?? 0.32;
  const delta = Math.min(0.1, Math.max(0, Number.isFinite(deltaSeconds) ? deltaSeconds : 0));
  const mixBand = (from: number, to: number) => {
    const safeFrom = clamp01(from);
    // A missing reading (analyser torn down mid-frame) keeps the last good level rather than
    // collapsing the scene to silence.
    const safeTo = Number.isFinite(to) ? clamp01(to) : safeFrom;
    const tau = safeTo > safeFrom ? attack : release;
    const alpha = 1 - Math.exp(-delta / Math.max(0.001, tau));
    return clamp01(safeFrom + (safeTo - safeFrom) * alpha);
  };
  return {
    bass: mixBand(previous.bass, target.bass),
    lowMid: mixBand(previous.lowMid, target.lowMid),
    mid: mixBand(previous.mid, target.mid),
    vocal: mixBand(previous.vocal, target.vocal),
    treble: mixBand(previous.treble, target.treble),
  };
};

/** A slow running average, used as the "normal" level a beat is measured against. */
export const followAverage = (previous: number, sample: number, deltaSeconds: number, tau = 2.4) => {
  const delta = Math.min(0.1, Math.max(0, Number.isFinite(deltaSeconds) ? deltaSeconds : 0));
  const alpha = 1 - Math.exp(-delta / Math.max(0.001, tau));
  const safePrevious = clamp01(previous);
  const safeSample = Number.isFinite(sample) ? clamp01(sample) : safePrevious;
  return clamp01(safePrevious + (safeSample - safePrevious) * alpha);
};

/**
 * Beat envelope in 0..1: jumps when the bass rises above its own rolling average, then decays.
 * Real FFT data gives this for free; the synthetic fallback in `audioBands.ts` swings its bass
 * band, so the stage still pulses when Web Audio is unavailable (YouTube, tainted media).
 */
export const nextBeatPulse = (
  previousPulse: number,
  bass: number,
  averageBass: number,
  deltaSeconds: number,
  decaySeconds = 0.42,
) => {
  const delta = Math.min(0.1, Math.max(0, Number.isFinite(deltaSeconds) ? deltaSeconds : 0));
  const decay = Math.exp(-delta / Math.max(0.05, decaySeconds));
  const attack = clamp01((clamp01(bass) - clamp01(averageBass)) * 2.6);
  return clamp01(Math.max(clamp01(previousPulse) * decay, attack));
};

const BAND_ANCHORS: ReadonlyArray<keyof AudioBandLevels> = ['bass', 'lowMid', 'mid', 'vocal', 'treble'];

/**
 * Interpolates the five bands into `barCount` values.
 *
 * `symmetric` folds the spectrum around its midpoint (bass at both ends, treble in the middle) so
 * a halo drawn from it reads as a deliberate mandala rather than a lopsided fan. The per-bar
 * shimmer is what keeps a held note from freezing into a flat ring.
 */
export const buildSoundscapeSpectrum = (options: {
  bands: AudioBandLevels;
  time: number;
  barCount: number;
  symmetric?: boolean;
  isPlaying?: boolean;
  floor?: number;
}): number[] => {
  const count = Math.max(3, Math.round(Number.isFinite(options.barCount) ? options.barCount : 3));
  const time = Number.isFinite(options.time) ? options.time : 0;
  const floor = options.floor ?? 0.07;
  const isPlaying = options.isPlaying ?? true;
  const anchors = BAND_ANCHORS.map(key => clamp01(options.bands[key]));

  return Array.from({ length: count }, (_, index) => {
    const linear = index / (count - 1);
    const position = options.symmetric ? 1 - Math.abs(linear * 2 - 1) : linear;
    const scaled = position * (anchors.length - 1);
    const low = Math.floor(scaled);
    const high = Math.min(anchors.length - 1, low + 1);
    // Cosine easing hides the seams between adjacent bands.
    const blend = (1 - Math.cos((scaled - low) * Math.PI)) / 2;
    const base = anchors[low] * (1 - blend) + anchors[high] * blend;
    const shimmer = isPlaying
      ? 1
        + Math.sin(time * 2.1 + index * 0.72) * 0.16
        + Math.sin(time * 3.7 - index * 1.93) * 0.09
      : 1;
    return clamp01(floor + base * 0.92 * shimmer);
  });
};

/** Waveform geometry in a fixed viewBox, rasterised at device size by `preserveAspectRatio`. */
export type WaveformPaths = { line: string; fill: string };

const round = (value: number) => Math.round(value * 100) / 100;

const smoothPath = (points: ReadonlyArray<{ x: number; y: number }>) => {
  if (points.length === 0) return '';
  let path = `M ${round(points[0].x)} ${round(points[0].y)}`;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    const midX = (previous.x + current.x) / 2;
    const midY = (previous.y + current.y) / 2;
    path += ` Q ${round(previous.x)} ${round(previous.y)} ${round(midX)} ${round(midY)}`;
  }
  const last = points[points.length - 1];
  path += ` L ${round(last.x)} ${round(last.y)}`;
  return path;
};

/**
 * A mirrored ribbon: the spectrum as an upper contour, its reflection below, closed into a fill.
 * The same values are reused for both edges so the ribbon stays symmetric around the axis.
 */
export const buildWaveformPaths = (options: {
  values: readonly number[];
  width?: number;
  height?: number;
  amplitude?: number;
}): WaveformPaths => {
  const width = options.width ?? 1000;
  const height = options.height ?? 120;
  const amplitude = Math.min(0.9, Math.max(0, options.amplitude ?? 0.82));
  const values = options.values.length >= 2 ? options.values : [0.08, 0.08];
  const centerY = height / 2;
  const halfSpan = (height / 2) * amplitude;

  const upper = values.map((value, index) => ({
    x: (index / (values.length - 1)) * width,
    y: centerY - clamp01(value) * halfSpan,
  }));
  const lower = upper
    .slice()
    .reverse()
    .map(point => ({ x: point.x, y: centerY + (centerY - point.y) }));

  return {
    line: smoothPath(upper),
    fill: `${smoothPath(upper.concat(lower))} Z`,
  };
};

/** The spectrum's own length drives the halo; exported so markup and motion agree on the count. */
export const SOUNDSCAPE_HALO_BARS = 64;
export const SOUNDSCAPE_WAVE_SAMPLES = 72;
