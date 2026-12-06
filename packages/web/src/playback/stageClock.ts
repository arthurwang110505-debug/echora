// src/playback/stageClock.ts
//
// Which clock the stage draws from, decided by the song that is playing.
//
// There are two continuous clocks:
//   * `playbackClock` reads the app's own `<audio>` element - right for local and uploaded files;
//   * `extrapolatedClock` interpolates the YouTube IFrame player's sampled position.
//
// The player used to try them in order (`getPlaybackClockReading() ?? readExtrapolatedClock()`),
// on the assumption that a remote source has no `<audio>` element and so the first answers null.
// It does not: `LocalAudioController` is mounted for the whole app, and for a YouTube song its
// element simply has no source and reads `currentTime === 0` - a perfectly valid number. So every
// YouTube song drew the stage at 0 s: the music played, the lyrics never moved.
//
// Choosing by source removes the guess. A source with neither clock (Spotify, or nothing loaded)
// answers null, which tells the stage to fall back to the player's store time.

import { getPlaybackClockReading } from './playbackClock';
import { readExtrapolatedClock } from './extrapolatedClock';
import { isFileAudioSource } from '../utils/sourceState';

export const readSourceStageClock = (source: string | null | undefined): number | null => {
  if (isFileAudioSource(source)) return getPlaybackClockReading();
  if (source === 'ytmusic') return readExtrapolatedClock();
  return null;
};
