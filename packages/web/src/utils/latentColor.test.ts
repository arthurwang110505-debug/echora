import { describe, expect, it } from 'vitest';
import { buildLatentCustomPalette, LATENT_COLOR_PRESETS, normalizeHexColor } from './latentColor';
import { resolveLatentShaderColors } from '../original-folia-visualizers/backgrounds/latent/LatentBackground';
import type { Theme } from '../types';

const luminance = (hex: string) => {
  const value = Number.parseInt(hex.slice(1), 16);
  return (((value >> 16) & 255) * 0.2126 + ((value >> 8) & 255) * 0.7152 + (value & 255) * 0.0722) / 255;
};

const THEME = {
  name: 'spec',
  backgroundColor: '#07090E',
  primaryColor: '#FFFFFF',
  accentColor: '#62F5C4',
  secondaryColor: '#888888',
  fontStyle: 'sans',
  animationIntensity: 'normal',
} as Theme;

describe('normalizeHexColor', () => {
  it.each([
    ['#F26419', '#F26419'],
    ['f26419', '#F26419'],
    ['  #f26419  ', '#F26419'],
    ['#F26419;', '#F26419'],
    ['#f64', '#FF6644'],
  ])('reads %j as %s', (input, expected) => {
    expect(normalizeHexColor(input)).toBe(expected);
  });

  it.each(['', '#', '#F2641', '#F264199', 'orange', 'rgb(242,100,25)', '#GGGGGG', null, undefined])(
    'rejects %j',
    input => {
      expect(normalizeHexColor(input as string)).toBeNull();
    },
  );

  it('ships presets that are already normalised', () => {
    for (const preset of LATENT_COLOR_PRESETS) expect(normalizeHexColor(preset)).toBe(preset);
  });
});

describe('buildLatentCustomPalette', () => {
  it('keeps the colour as entered as the dominant stop and the dithering front', () => {
    const palette = buildLatentCustomPalette('#f26419')!;
    expect(palette.mesh[0]).toBe('#F26419');
    expect(palette.ditheringFront).toBe('#F26419');
    expect(palette.mesh).toHaveLength(6);
    for (const stop of palette.mesh) expect(stop).toMatch(/^#[0-9A-F]{6}$/);
  });

  it('builds a deep shade of the same hue for the backdrop, dark enough for light lyrics', () => {
    const palette = buildLatentCustomPalette('#F26419')!;
    expect(palette.backdrop).toBe(palette.ditheringBack);
    expect(luminance(palette.backdrop)).toBeLessThan(0.15);
    // Same hue family: red channel leads, as it does in #F26419.
    const value = Number.parseInt(palette.backdrop.slice(1), 16);
    expect((value >> 16) & 255).toBeGreaterThan(value & 255);
  });

  it('keeps even a near-white pick readable', () => {
    expect(luminance(buildLatentCustomPalette('#FFFFFF')!.backdrop)).toBeLessThan(0.15);
  });

  it('answers null for something that is not a colour', () => {
    expect(buildLatentCustomPalette('nope')).toBeNull();
    expect(buildLatentCustomPalette(null)).toBeNull();
  });
});

describe('resolveLatentShaderColors with a custom colour', () => {
  it('replaces the cover palette and supplies a backdrop', () => {
    const colors = resolveLatentShaderColors(['#112233', '#445566'], THEME, 'custom', '#F26419');
    expect(colors.mesh[0]).toBe('#F26419');
    expect(colors.mesh).not.toContain('#112233');
    expect(colors.backdrop).toBeDefined();
  });

  it('falls back to the cover palette when the custom colour is unreadable', () => {
    // Not 'bad': that is a valid three-digit code (#BBAADD).
    const colors = resolveLatentShaderColors(['#112233'], THEME, 'custom', 'nope');
    expect(colors.mesh[0]).toBe('#112233');
    expect(colors.backdrop).toBeUndefined();
  });

  it('leaves the cover modes untouched', () => {
    expect(resolveLatentShaderColors(['#112233'], THEME, 'cover-theme', '#F26419').mesh[0]).toBe('#112233');
  });
});
