import { describe, expect, it } from 'vitest';
import type { AudioBandLevels } from './audioBands';
import {
  buildSoundscapeSpectrum,
  buildWaveformPaths,
  followAverage,
  nextBeatPulse,
  smoothAudioBands,
  SOUNDSCAPE_RESTING_BANDS,
} from './soundscapeMotion';

const LOUD: AudioBandLevels = { bass: 0.9, lowMid: 0.7, mid: 0.5, vocal: 0.4, treble: 0.3 };

describe('smoothAudioBands', () => {
  it('rises toward a louder frame without overshooting it', () => {
    const next = smoothAudioBands(SOUNDSCAPE_RESTING_BANDS, LOUD, 1 / 60);
    expect(next.bass).toBeGreaterThan(SOUNDSCAPE_RESTING_BANDS.bass);
    expect(next.bass).toBeLessThanOrEqual(LOUD.bass);
    for (const value of Object.values(next)) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  it('releases more slowly than it attacks', () => {
    const attacked = smoothAudioBands({ ...LOUD }, SOUNDSCAPE_RESTING_BANDS, 1 / 60).bass;
    const released = smoothAudioBands(SOUNDSCAPE_RESTING_BANDS, LOUD, 1 / 60).bass;
    // Rising covers more of the distance in one frame than falling does.
    expect(released - SOUNDSCAPE_RESTING_BANDS.bass).toBeGreaterThan(LOUD.bass - attacked);
  });

  it('is frame-rate independent: two half steps land where one step would', () => {
    const single = smoothAudioBands(SOUNDSCAPE_RESTING_BANDS, LOUD, 0.1).mid;
    const twice = smoothAudioBands(
      smoothAudioBands(SOUNDSCAPE_RESTING_BANDS, LOUD, 0.05),
      LOUD,
      0.05,
    ).mid;
    expect(twice).toBeCloseTo(single, 5);
  });

  it('survives a backgrounded tab (huge or negative deltas) without teleporting', () => {
    const jumped = smoothAudioBands(SOUNDSCAPE_RESTING_BANDS, LOUD, 30);
    expect(jumped.bass).toBeLessThan(LOUD.bass);
    const rewound = smoothAudioBands(LOUD, SOUNDSCAPE_RESTING_BANDS, -2);
    expect(rewound.bass).toBeCloseTo(LOUD.bass, 5);
  });
});

describe('nextBeatPulse / followAverage', () => {
  it('jumps when the bass clears its rolling average, then decays', () => {
    const hit = nextBeatPulse(0, 0.9, 0.3, 1 / 60);
    expect(hit).toBeGreaterThan(0.5);
    let pulse = hit;
    let previous = hit;
    for (let frame = 0; frame < 120; frame += 1) {
      pulse = nextBeatPulse(pulse, 0.3, 0.3, 1 / 60);
      expect(pulse).toBeLessThanOrEqual(previous);
      previous = pulse;
    }
    expect(pulse).toBeLessThan(0.05);
    expect(pulse).toBeGreaterThanOrEqual(0);
  });

  it('never leaves the 0..1 range', () => {
    expect(nextBeatPulse(2, 3, -4, 1 / 60)).toBeLessThanOrEqual(1);
    expect(nextBeatPulse(-1, 0, 1, 1 / 60)).toBeGreaterThanOrEqual(0);
  });

  it('follows a level slowly and clamps junk input', () => {
    const first = followAverage(0.2, 1, 1 / 60);
    expect(first).toBeGreaterThan(0.2);
    expect(first).toBeLessThan(0.3);
    expect(followAverage(0.5, Number.NaN, 1 / 60)).toBeCloseTo(0.5, 5);
  });
});

describe('buildSoundscapeSpectrum', () => {
  it('returns one bounded value per bar', () => {
    const spectrum = buildSoundscapeSpectrum({ bands: LOUD, time: 12.5, barCount: 64 });
    expect(spectrum).toHaveLength(64);
    for (const value of spectrum) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThan(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  it('is deterministic for the same inputs', () => {
    const options = { bands: LOUD, time: 9.25, barCount: 32, symmetric: true } as const;
    expect(buildSoundscapeSpectrum(options)).toEqual(buildSoundscapeSpectrum(options));
  });

  it('mirrors exactly around the midpoint when the shimmer is off', () => {
    const spectrum = buildSoundscapeSpectrum({
      bands: LOUD,
      time: 3,
      barCount: 33,
      symmetric: true,
      isPlaying: false,
    });
    spectrum.forEach((value, index) => {
      expect(value).toBeCloseTo(spectrum[spectrum.length - 1 - index], 6);
    });
  });

  it('grows with the bass band and stays near the floor when silent', () => {
    const quiet = buildSoundscapeSpectrum({ bands: SOUNDSCAPE_RESTING_BANDS, time: 0, barCount: 16, isPlaying: false });
    const loud = buildSoundscapeSpectrum({ bands: LOUD, time: 0, barCount: 16, isPlaying: false });
    expect(Math.max(...loud)).toBeGreaterThan(Math.max(...quiet) + 0.4);
    expect(Math.max(...quiet)).toBeLessThan(0.12);
  });

  it('keeps changing over time while playing, but freezes when paused', () => {
    const a = buildSoundscapeSpectrum({ bands: LOUD, time: 1, barCount: 16 });
    const b = buildSoundscapeSpectrum({ bands: LOUD, time: 1.4, barCount: 16 });
    expect(a).not.toEqual(b);
    const pausedA = buildSoundscapeSpectrum({ bands: LOUD, time: 1, barCount: 16, isPlaying: false });
    const pausedB = buildSoundscapeSpectrum({ bands: LOUD, time: 1.4, barCount: 16, isPlaying: false });
    expect(pausedA).toEqual(pausedB);
  });
});

describe('buildWaveformPaths', () => {
  const values = buildSoundscapeSpectrum({ bands: LOUD, time: 4, barCount: 24 });

  it('builds a closed, NaN-free ribbon', () => {
    const path = buildWaveformPaths({ values });
    expect(path.line.startsWith('M ')).toBe(true);
    expect(path.fill.endsWith(' Z')).toBe(true);
    expect(path.line).not.toContain('NaN');
    expect(path.fill).not.toContain('NaN');
    expect(path.fill).not.toContain('Infinity');
  });

  it('mirrors the upper contour below the axis', () => {
    const narrow = buildWaveformPaths({ values: [0.8, 0.8], width: 1000, height: 120, amplitude: 0.8 });
    const numbers = narrow.fill.match(/-?\d+(\.\d+)?/g)?.map(Number) ?? [];
    const ys = numbers.filter((_, index) => index % 2 === 1);
    expect(Math.min(...ys)).toBeLessThan(60);
    expect(Math.max(...ys)).toBeGreaterThan(60);
  });

  it('degrades to a flat line instead of throwing on empty input', () => {
    const path = buildWaveformPaths({ values: [] });
    expect(path.line).toContain('M ');
    expect(path.fill.endsWith(' Z')).toBe(true);
    expect(path.fill).not.toContain('NaN');
  });
});
