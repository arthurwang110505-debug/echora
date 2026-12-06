import { afterEach, describe, expect, it } from 'vitest';
import { setPlaybackClockElement } from './playbackClock';
import { __resetExtrapolatedClockForTests, sampleExtrapolatedClock } from './extrapolatedClock';
import { readSourceStageClock } from './stageClock';

/** The app-wide `<audio>` with no source loaded, as it sits during a YouTube song. */
const idleElement = () => ({ currentTime: 0 }) as HTMLAudioElement;

afterEach(() => {
  setPlaybackClockElement(null);
  __resetExtrapolatedClockForTests();
});

describe('readSourceStageClock', () => {
  // The regression: the element is mounted for the whole app, so it always answered 0 and the
  // YouTube clock behind it was never asked. Lyrics stood still while the song played.
  it('reads the YouTube clock for a YouTube song even though the idle <audio> answers 0', () => {
    setPlaybackClockElement(idleElement());
    sampleExtrapolatedClock(42.5, { reset: true });

    const reading = readSourceStageClock('ytmusic');

    expect(reading).not.toBeNull();
    expect(reading!).toBeGreaterThanOrEqual(42.5);
    expect(reading!).toBeLessThan(43.5);
  });

  it('reads the <audio> element for local and uploaded files, never a leftover YouTube sample', () => {
    sampleExtrapolatedClock(90, { reset: true });
    setPlaybackClockElement({ currentTime: 12.25 } as HTMLAudioElement);

    expect(readSourceStageClock('local')).toBe(12.25);
    expect(readSourceStageClock('upload')).toBe(12.25);
  });

  it('has no opinion for a source without a continuous clock, so the stage uses the store time', () => {
    setPlaybackClockElement(idleElement());
    sampleExtrapolatedClock(30, { reset: true });

    expect(readSourceStageClock('spotify')).toBeNull();
    expect(readSourceStageClock(undefined)).toBeNull();
  });

  it('has no opinion for YouTube before the player has reported a position', () => {
    setPlaybackClockElement(idleElement());
    expect(readSourceStageClock('ytmusic')).toBeNull();
  });
});
