// src/original-folia-visualizers/beatFx/beatFxLive.ts
//
// Echora stand-in for Folia's 智能动感模式 (smart beat FX) live state.
//
// Upstream (`src/services/beatFx/*`, `src/stores/motionSignals.ts`) runs the Beat This! model over
// the decoded audio of the track and publishes beat / downbeat envelopes that Sonnet reads through
// `sonnetBeatFx.ts`. Echora plays Spotify and YouTube through their own players and never gets the
// raw audio, so there is nothing to analyse: this module answers "no beats installed" everywhere.
//
// Keeping the same names as upstream means `sonnetBeatFx.ts`, `sonnetShotFrame.ts` and
// `sonnetShotMg.ts` stay byte-for-byte close to upstream, and every beat code path falls through to
// the original (non-beat) frame - exactly what upstream draws with the mode switched off. Wiring a
// real source later only means replacing this file.

/** One fired beat, as upstream's beat clock publishes it (`services/beatFx/clock.ts`). */
export interface BeatFxEvent {
    t: number;
    kind: 'beat' | 'downbeat';
    tone?: { low: number; mid: number; high: number };
    barPos?: number | null;
}

/** Always false: Echora has no beat source, so no track ever has its beats installed. */
export const isBeatFxReady = (): boolean => false;

/** Always false: nothing is listening to the audio. */
export const isBeatFxHearing = (): boolean => false;

export const getBeatFxLastBeat = (): BeatFxEvent | null => null;

export const getBeatFxLastDownbeat = (): BeatFxEvent | null => null;

export const getBeatFxRotationSign = (): number => 1;

/** Beat / downbeat impact envelopes (upstream: `stores/motionSignals.ts`). Constant zero here. */
const ZERO_SIGNAL = { get: () => 0 } as const;
export const beatImpact = ZERO_SIGNAL;
export const downbeatImpact = ZERO_SIGNAL;

/** 智能动感模式 is not offered in Echora; the runtime is always created with it off. */
export const SMART_BEAT_AVAILABLE = false;
