// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LyriclessSoundscapeStage from './LyriclessSoundscapeStage';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const THEME = {
  backgroundColor: '#07090e',
  primaryColor: '#6366f1',
  accentColor: '#62f5c4',
  secondaryColor: '#22d3ee',
};

const frames = new Map<number, FrameRequestCallback>();
let nextFrameHandle = 0;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let start = 0;

const Stage = ({ isPlaying }: { isPlaying: boolean }) => (
  <LyriclessSoundscapeStage
    coverUrl="https://example.com/drift.jpg"
    songTitle="Drift"
    songArtist="Echora Sessions"
    displayedTime={30}
    duration={180}
    isPlaying={isPlaying}
    theme={THEME}
  />
);

const flushFrame = (offsetMs: number) => {
  act(() => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(callback => callback(start + offsetMs));
  });
};

beforeEach(() => {
  frames.clear();
  nextFrameHandle = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    nextFrameHandle += 1;
    frames.set(nextFrameHandle, callback);
    return nextFrameHandle;
  });
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => {
    frames.delete(handle);
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  start = performance.now();
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe('LyriclessSoundscapeStage animation loop', () => {
  it('drives the halo, beat, waveform and progress from animation frames', () => {
    act(() => root?.render(<Stage isPlaying />));
    const stage = container?.querySelector<HTMLElement>('.soundscape-stage');
    expect(stage).toBeTruthy();
    expect(frames.size).toBeGreaterThan(0);

    const firstBar = () => container?.querySelector<HTMLElement>('.soundscape-halo-bar');
    const waveLine = () => container?.querySelector('.soundscape-wave-line');
    const before = {
      bar: firstBar()?.style.getPropertyValue('--v') ?? '',
      wave: waveLine()?.getAttribute('d') ?? '',
    };

    flushFrame(24);
    flushFrame(48);
    flushFrame(72);

    // The synthetic fallback swings its bass band, so the spectrum has to leave its resting
    // shape after a few frames even though there is no analyser in this test.
    const movedBars = Array.from(container?.querySelectorAll<HTMLElement>('.soundscape-halo-bar') ?? [])
      .filter(bar => bar.style.getPropertyValue('--v') !== before.bar);
    expect(movedBars.length).toBeGreaterThan(40);
    expect(waveLine()?.getAttribute('d')).not.toBe(before.wave);

    expect(Number(stage?.style.getPropertyValue('--soundscape-beat'))).toBeGreaterThanOrEqual(0);
    expect(Number(stage?.style.getPropertyValue('--soundscape-energy'))).toBeGreaterThan(0);

    // The loop extrapolates its own clock: 72 ms in, the hairline is still near 30 s / 180 s.
    const progress = container?.querySelector<HTMLElement>('.soundscape-progress-fill');
    expect(progress?.style.getPropertyValue('transform')).toMatch(/scaleX\(0\.16/);

    // The loop keeps itself scheduled.
    expect(frames.size).toBeGreaterThan(0);
  });

  it('paints a resting frame and stops scheduling frames when paused', () => {
    act(() => root?.render(<Stage isPlaying={false} />));
    expect(frames.size).toBe(0);

    const bar = container?.querySelector<HTMLElement>('.soundscape-halo-bar');
    // The resting spectrum is a low, quiet bar rather than the loudest one seen while playing.
    expect(Number(bar?.style.getPropertyValue('--v'))).toBeLessThan(0.15);

    const progress = container?.querySelector<HTMLElement>('.soundscape-progress-fill');
    expect(progress?.style.getPropertyValue('transform')).toMatch(/scaleX\(0\.16/);
  });

  it('stops the loop when playback pauses mid-song', () => {
    act(() => root?.render(<Stage isPlaying />));
    flushFrame(16);
    expect(frames.size).toBeGreaterThan(0);

    act(() => root?.render(<Stage isPlaying={false} />));
    // The effect cleanup cancels the pending frame and the paused branch schedules nothing.
    expect(frames.size).toBe(0);
  });
});
