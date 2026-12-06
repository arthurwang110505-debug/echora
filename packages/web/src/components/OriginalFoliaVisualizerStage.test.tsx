// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MotionValue } from 'framer-motion';
import type { Line, ThemeConfig } from '@echora/core';

// The stage re-renders on every clock tick (the player passes `displayedTime` as a number and
// re-renders on every store write - every 50 ms for YouTube Music). The visualizer underneath must
// not: every mode reads time from the `currentTime` MotionValue, and re-rendering 镜台's React Three
// Fiber scene 20 times a second was its stutter. This pins that boundary.
const renderer = vi.hoisted(() => ({
  renders: 0,
  lastProps: null as null | Record<string, unknown>,
}));

vi.mock('./OriginalVisualizerRendererProxy', () => ({
  default: (props: Record<string, unknown>) => {
    renderer.renders += 1;
    renderer.lastProps = props;
    return <div data-testid="visualizer" />;
  },
}));
vi.mock('../utils/stageProbe', () => ({
  beginStageProbe: vi.fn(),
  endStageProbe: vi.fn(),
  installStageProbeGlobals: vi.fn(),
}));
vi.mock('../playback/localAudioAnalyser', () => ({ sampleLocalAudioBands: () => null }));

const { default: OriginalFoliaVisualizerStage } = await import('./OriginalFoliaVisualizerStage');

const LINES: Line[] = [
  { fullText: 'one', startTime: 0, endTime: 4000, words: [] },
  { fullText: 'two', startTime: 4000, endTime: 8000, words: [] },
];
const THEME = {
  name: 'test',
  backgroundColor: '#000000',
  primaryColor: '#ffffff',
  accentColor: '#62f5c4',
  secondaryColor: '#888888',
  fontStyle: 'sans',
  animationIntensity: 'normal',
} as unknown as ThemeConfig;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

type StageProps = Parameters<typeof OriginalFoliaVisualizerStage>[0];

const baseProps = (overrides: Partial<StageProps> = {}): StageProps => ({
  lines: LINES,
  activeLineIndex: 0,
  displayedTime: 1,
  isPlaying: false,
  theme: THEME,
  visualizerMode: 'diorama',
  songTitle: 'Song',
  songArtist: 'Artist',
  // A fresh function every render, as the player passes them.
  onSeekLine: () => undefined,
  onResyncLine: () => undefined,
  ...overrides,
});

const render = async (props: StageProps) => {
  await act(async () => {
    root!.render(<OriginalFoliaVisualizerStage {...props} />);
  });
};

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  renderer.renders = 0;
  renderer.lastProps = null;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  host?.remove();
  host = null;
});

describe('OriginalFoliaVisualizerStage render boundary', () => {
  it('does not re-render the visualizer for clock ticks', async () => {
    await render(baseProps({ displayedTime: 1, isPlaying: true }));
    const afterMount = renderer.renders;

    for (let tick = 1; tick <= 20; tick += 1) {
      await render(baseProps({ displayedTime: 1 + tick * 0.05, isPlaying: true }));
    }

    expect(renderer.renders).toBe(afterMount);
  });

  it('re-renders when the line changes', async () => {
    await render(baseProps({ activeLineIndex: 0 }));
    const afterMount = renderer.renders;

    await render(baseProps({ activeLineIndex: 1, displayedTime: 4.2 }));

    expect(renderer.renders).toBe(afterMount + 1);
    expect(renderer.lastProps?.currentLineIndex).toBe(1);
  });

  it('hands the visualizers a song identity, preferring the explicit seed', async () => {
    // 镜台 tells a song change from a re-render by this seed; without one it cut on every line.
    await render(baseProps({ seed: 'local:42' }));
    expect(renderer.lastProps?.seed).toBe('local:42');

    await render(baseProps({ seed: undefined, songTitle: 'Song', songArtist: 'Artist' }));
    expect(renderer.lastProps?.seed).toBe('Song|Artist');
  });

  it('hands Latent the custom colour, and nothing extra while following the cover', async () => {
    await render(baseProps({ backgroundMode: 'latent', latentColor: '#F26419' }));
    const tuning = (renderer.lastProps?.background as { latent?: { tuning?: Record<string, unknown> } }).latent?.tuning;
    expect(tuning?.colorSource).toBe('custom');
    expect(tuning?.customColor).toBe('#F26419');

    await render(baseProps({ backgroundMode: 'latent', latentColor: null }));
    expect(renderer.lastProps?.background).toEqual({ mode: 'latent' });
  });

  it('still calls the latest seek callback through its stable stand-in', async () => {
    const first = vi.fn();
    const latest = vi.fn();
    await render(baseProps({ onSeekLine: first }));
    await render(baseProps({ onSeekLine: latest, displayedTime: 2 }));

    (renderer.lastProps?.onLyricLineSeek as (time: number) => void)(3);

    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledWith(3);
  });

  it('moves the visualizer clock on a seek while paused', async () => {
    await render(baseProps({ isPlaying: false, displayedTime: 1 }));
    const clock = renderer.lastProps?.currentTime as MotionValue<number>;

    await render(baseProps({ isPlaying: false, displayedTime: 6.5 }));

    expect(clock.get()).toBe(6.5);
  });
});
