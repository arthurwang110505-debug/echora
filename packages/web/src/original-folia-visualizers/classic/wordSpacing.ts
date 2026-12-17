// src/original-folia-visualizers/classic/wordSpacing.ts
//
// The gap after one classic-mode word. Two forces act on it:
//
//   1. Neighbouring words scale up while active (up to ~1.4x), so the layout
//      box has to pre-pay each word's scale overflow or the glyphs collide.
//   2. A minimum *visible* gap has to survive whatever squeezing the line
//      needed to fit — shrinking the font or wrapping is the honest way to
//      fit a long line, compressing the word gap to nothing is not: glued
//      words (`Caughtinspell`) are the single most visible failure a lyric
//      stage can ship.
//
// The compact-viewport path used to cap this margin at 0.22em, which removed
// exactly the overflow compensation the scaled neighbours needed. The floor
// below replaces that cap: the margin is the larger of the compensated value
// and the minimum readable gap, in every viewport.

/** Smallest acceptable gap between two words, as a fraction of the font size. */
export const CLASSIC_MIN_WORD_GAP_EM = 0.22;

export interface ClassicWordMarginInput {
  /** Measured layout width of this word at the line font size. */
  wordWidthPx: number;
  /** Measured layout width of the next word (0 on the last word). */
  nextWordWidthPx: number;
  /** This word's scale while active (layout scale x active multiplier). */
  wordActiveScale: number;
  /** The next word's scale while active (1 on the last word). */
  nextActiveScale: number;
  /** `x_i - x_next`: how much closer the random offsets already placed them. */
  xOffsetDiffPx: number;
  /** Line font size in px; the minimum gap is expressed against it. */
  pxFontSize: number;
  /** User tuning multiplier (0..2, default 0.7). Never undercuts the floor below. */
  spacingMultiplier: number;
  isChaotic: boolean;
}

export const resolveClassicWordMarginRightPx = ({
  wordWidthPx,
  nextWordWidthPx,
  wordActiveScale,
  nextActiveScale,
  xOffsetDiffPx,
  pxFontSize,
  spacingMultiplier,
  isChaotic,
}: ClassicWordMarginInput): number => {
  const baseGapPx = 0.05 * pxFontSize;
  const halfOverflow = (width: number, scale: number) => (width * (scale - 1)) / 2;
  const calculatedMargin = (
    halfOverflow(wordWidthPx, wordActiveScale)
    + halfOverflow(nextWordWidthPx, nextActiveScale)
    + xOffsetDiffPx
    + baseGapPx
  ) * spacingMultiplier;
  const tuningFloorPx = (isChaotic ? 0.08 : 0.12) * pxFontSize * spacingMultiplier;
  const readableFloorPx = CLASSIC_MIN_WORD_GAP_EM * pxFontSize;
  return Math.max(1, tuningFloorPx, readableFloorPx, calculatedMargin);
};
