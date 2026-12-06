// src/utils/latentColor.ts
//
// The Latent background's custom colour: parsing what the listener pastes, and turning one colour
// into the whole palette the background needs.
//
// Latent normally takes its colours from the cover art (six extracted colours across two shader
// layers). A custom colour replaces that with a single choice, so this file expands that choice
// into a full palette. The colour as entered stays the dominant hue, nearby shades give the mesh
// some depth, and a deep shade of the same hue becomes the backdrop and the dimming overlay.
// That deep shade is what makes the background "become" the chosen colour instead of an orange
// smear on a navy theme background, and it keeps light lyric text readable even for a pale pick.

/** One-tap swatches. The first is the example from the feature request. */
export const LATENT_COLOR_PRESETS: readonly string[] = [
  '#F26419',
  '#F6AE2D',
  '#E63946',
  '#FF5DA2',
  '#9B5DE5',
  '#3A86FF',
  '#00B4D8',
  '#2EC4B6',
  '#62F5C4',
];

/**
 * A pasted colour as `#RRGGBB`, or null when it is not one.
 *
 * Accepts what people actually copy: `#F26419`, `F26419`, `#f64`, or with stray spaces or a
 * trailing semicolon from a stylesheet. Anything else (names, rgb(), partial input while typing)
 * is null, so the caller can keep the last good colour and simply wait.
 */
export const normalizeHexColor = (input: string | null | undefined): string | null => {
  if (typeof input !== 'string') return null;
  const body = input.trim().replace(/;$/, '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(body)) {
    return `#${body.split('').map(digit => digit + digit).join('')}`.toUpperCase();
  }
  if (/^[0-9a-f]{6}$/i.test(body)) return `#${body}`.toUpperCase();
  return null;
};

type Hsl = { h: number; s: number; l: number };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const hexToHsl = (hex: string): Hsl => {
  const value = Number.parseInt(hex.slice(1), 16);
  const r = ((value >> 16) & 255) / 255;
  const g = ((value >> 8) & 255) / 255;
  const b = (value & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r
    ? ((g - b) / d + (g < b ? 6 : 0))
    : max === g
      ? (b - r) / d + 2
      : (r - g) / d + 4;
  return { h: h * 60, s, l };
};

const hslToHex = ({ h, s, l }: Hsl): string => {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const light = clamp(l, 0, 1);
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;
  const [r, g, b] = hue < 60 ? [c, x, 0]
    : hue < 120 ? [x, c, 0]
      : hue < 180 ? [0, c, x]
        : hue < 240 ? [0, x, c]
          : hue < 300 ? [x, 0, c]
            : [c, 0, x];
  const channel = (value: number) => Math.round((value + m) * 255).toString(16).padStart(2, '0');
  return `#${channel(r)}${channel(g)}${channel(b)}`.toUpperCase();
};

export interface LatentCustomPalette {
  /** Six mesh-gradient stops; the first is the colour as entered. */
  mesh: string[];
  ditheringFront: string;
  ditheringBack: string;
  /** The deep shade under and over the shaders: container fill and dimming overlay. */
  backdrop: string;
}

/** Expands one colour into the full Latent palette. Null when `color` is not a hex colour. */
export const buildLatentCustomPalette = (color: string | null | undefined): LatentCustomPalette | null => {
  const base = normalizeHexColor(color);
  if (!base) return null;
  const { h, s, l } = hexToHsl(base);
  const backdrop = hslToHex({ h, s: Math.min(s, 0.6) * 0.85, l: clamp(l * 0.22, 0.05, 0.11) });
  const shade = hslToHex({ h, s, l: clamp(l * 0.55, 0.12, 0.38) });
  const light = hslToHex({ h: h + 14, s: Math.min(1, s * 1.05), l: clamp(l + 0.16, 0.3, 0.8) });
  const warm = hslToHex({ h: h - 18, s, l: clamp(l * 0.85, 0.18, 0.6) });
  const glow = hslToHex({ h: h + 32, s: s * 0.9, l: clamp(l + 0.05, 0.25, 0.7) });
  return {
    mesh: [base, light, warm, shade, backdrop, glow],
    ditheringFront: base,
    ditheringBack: backdrop,
    backdrop,
  };
};
