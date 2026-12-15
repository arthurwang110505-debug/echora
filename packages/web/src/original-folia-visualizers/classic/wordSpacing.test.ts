import { describe, expect, it } from 'vitest';
import { CLASSIC_MIN_WORD_GAP_EM, resolveClassicWordMarginRightPx } from './wordSpacing';

const base = {
  wordWidthPx: 120,
  nextWordWidthPx: 90,
  wordActiveScale: 1.68,
  nextActiveScale: 1.68,
  xOffsetDiffPx: 0,
  pxFontSize: 32,
  spacingMultiplier: 0.7,
  isChaotic: false,
};

describe('resolveClassicWordMarginRightPx', () => {
  it('always leaves a readable minimum gap, even for short words that need no overflow room', () => {
    const margin = resolveClassicWordMarginRightPx({
      ...base,
      wordWidthPx: 24,
      nextWordWidthPx: 30,
      wordActiveScale: 1.1,
      nextActiveScale: 1.1,
      xOffsetDiffPx: -20,
    });
    expect(margin).toBeGreaterThanOrEqual(CLASSIC_MIN_WORD_GAP_EM * 32);
  });

  it('pre-pays the active-scale overflow so scaled neighbours cannot collide', () => {
    const margin = resolveClassicWordMarginRightPx(base);
    // (120*0.68/2 + 90*0.68/2 + 1.6) * 0.7 ≈ 51px — far above the old compact cap of 0.22em.
    expect(margin).toBeGreaterThan(40);
  });

  it('never drops below 1px and respects a wider user spacing multiplier', () => {
    expect(resolveClassicWordMarginRightPx({ ...base, spacingMultiplier: 0 })).toBeGreaterThanOrEqual(CLASSIC_MIN_WORD_GAP_EM * 32);
    const wide = resolveClassicWordMarginRightPx({ ...base, spacingMultiplier: 2 });
    const normal = resolveClassicWordMarginRightPx(base);
    expect(wide).toBeGreaterThan(normal);
  });
});
