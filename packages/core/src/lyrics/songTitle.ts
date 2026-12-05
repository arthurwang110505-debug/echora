// packages/core/src/lyrics/songTitle.ts
//
// Cleaning a song title before it is used as a lyrics search query.
//
// The problem this exists for is not subtle: a YouTube playlist item is not a song, it is a video.
// Its title carries the video's packaging, and its "artist" is whatever channel uploaded it.
//
//   title:  "YOASOBI「夜に駆ける」(Official Music Video)"
//   artist: "Ayase / YOASOBI"
//
// Searching LRCLIB with that title finds nothing, so the app reports "no lyrics" for a song that
// LRCLIB has had since the day it came out. Every rule below was chosen because a real title in the
// wild needs it, and the tests are that list of titles.
//
// Two rules govern everything here:
//
//   1. **This is only ever applied to a search query, never to a displayed title.** Cleaning is
//      heuristic, so it will sometimes be wrong; wrongness is harmless when it only means a
//      slightly different query, and unacceptable when it means the user's library shows
//      "夜に駆ける" as "夜".
//   2. **Prefer removing too little over removing too much.** A parenthetical stays unless it is
//      recognisable boilerplate; an unrecognised "(2021 Remaster)" costs one missed match, while
//      over-eager stripping mangles genuinely different songs into the same query.

/** Bracketed segments, ASCII and the full-width forms that dominate Japanese and Chinese titles. */
const BRACKET_PATTERNS = [
  /\(([^)]*)\)/g,
  /\[([^\]]*)\]/g,
  /【([^】]*)】/g,
  /「([^」]*)」/g,
  /『([^』]*)』/g,
];

/**
 * Packaging that never belongs in a lyrics query.
 *
 * Matched case-insensitively against the *contents* of a bracketed segment, so `(Official Video)`,
 * `【MV】` and `[Official Music Video]` are one rule. Deliberately not anchored: "Official Video HD"
 * and "MV Full Ver." are the same kind of noise.
 */
const NOISE_IN_BRACKETS = [
  /\bofficial\b/i,
  /\bmv\b/i,
  /\bmusic\s*video\b/i,
  /\bvideo\b/i,
  /\baudio\b/i,
  /\blyric\s*video\b/i,
  /\blyrics?\b/i,
  /\bvisuali[sz]er\b/i,
  /\bperformance\b/i,
  /\blive\b/i,
  /\bremaster(ed)?\b/i,
  /\bhd\b/i,
  /\b4k\b/i,
  /\b8d\b/i,
  /\bhi-?res\b/i,
  /\bcolor\s*coded\b/i,
  /\bkaraoke\b/i,
  /\binstrumental\b/i,
  /\bcover\b/i,
  /\bshort\s*ver(sion)?\.?\b/i,
  /\bfull\s*ver(sion)?\.?\b/i,
  /^\s*(mv|pv|tv\s*size|short|full)\s*$/i,
  // Spotify's `Song (feat. Someone)`: the guest performer is not part of the title of record.
  /^\s*(feat|ft|featuring)\.?\s/i,
  // `Let It Go (From "Frozen")`, `(From the Motion Picture …)`. Only with a quote or one of these
  // phrases, so a title that merely starts with "from" inside brackets is left alone.
  /^\s*from\s+(["“'「『]|the\s+(motion\s+picture|film|movie|series|anime|original|soundtrack))/i,
  /^\s*[「『【]?\s*(official|mv|pv)\s*[」』】]?\s*$/i,
];

/**
 * Packaging that survives outside brackets, because it is not bracketed in the wild.
 *
 * `- Topic` is the auto-generated YouTube channel suffix; `feat.` introduces a performer who is not
 * the artist of record, and keeping it makes the query a miss on the original track.
 */
const NOISE_INLINE = [
  /\s*[-–—]\s*topic\s*$/i,
  /\s*[-–—]\s*official\s*(music\s*)?(video|audio)\s*$/i,
  /\s+feat\.?\s+.*$/i,
  /\s+ft\.?\s+.*$/i,
  /\s+featuring\s+.*$/i,
  // Version markers that were unbracketed, or that survived a bracket being removed. These name a
  // *different recording* of the song, which is exactly what makes them a missed match when they
  // stay in the query.
  /\s*[-–—]?\s*\benglish\s*(ver|version)\b\.?\s*$/i,
  /\s*[-–—]?\s*\bjapanese\s*(ver|version)\b\.?\s*$/i,
  /\s*[-–—]?\s*\bacoustic\s*(ver|version)?\b\.?\s*$/i,
  /\s*[-–—]?\s*\b(tv|short|full)\s*(size|ver|version)\b\.?\s*$/i,
];

/**
 * Version markers that Spotify (and many uploads) attach after a spaced dash:
 *
 *   `Bohemian Rhapsody - Remastered 2011`, `Yesterday - Remastered 2009`, `Song - Live at Wembley`,
 *   `Song - Radio Edit`, `Let It Go - From "Frozen"/Soundtrack Version`.
 *
 * Matched against the text *after* the first spaced dash, anchored at its start. Without this,
 * `splitArtistAndTitle` reads the dash as `Artist - Title` and the query becomes title
 * "Remastered 2011" by artist "Bohemian Rhapsody" - the real artist is thrown away and LRCLIB
 * reports no lyrics for a song it has. Remixes are deliberately not here: a remix is a different
 * recording with its own lyric timing, and LRCLIB lists them under their own names.
 */
const VERSION_SUFFIX_MARKERS = [
  /^(\d{4}\s+)?(digital(ly)?\s+)?re-?master(ed)?\b/i,
  /^(\d{4}\s+)?(mono|stereo)\b/i,
  /^live\b/i,
  /^recorded\s+(at|live)\b/i,
  /^(radio|single|album|clean|explicit|extended|short|original|edit)(\s+(version|edit|mix|ver\.?))?\s*$/i,
  /^(\d{4}|single|album|radio|mono|stereo)\s+(version|mix|edit|ver\.?)\b/i,
  /^(acoustic|demo|unplugged|instrumental|bonus\s*track)\b/i,
  /^from\s+/i,
  /^(sped\s*up|slowed)\b/i,
  /^(feat|ft|featuring)\.?\s/i,
];

/** True when the part after a spaced dash names a version of the song rather than the song. */
export const isVersionSuffix = (segment: string): boolean => {
  const value = segment.trim();
  return Boolean(value) && VERSION_SUFFIX_MARKERS.some(pattern => pattern.test(value));
};

/**
 * Drops a trailing `- <version marker>` (see `VERSION_SUFFIX_MARKERS`), at the first spaced dash
 * whose remainder is one. `Artist - Song` is left untouched because `Song` is not a version marker.
 */
export const stripVersionSuffix = (raw: string): string => {
  const value = raw.trim();
  const separator = /\s+[-–—]\s+/g;
  let match: RegExpExecArray | null;
  while ((match = separator.exec(value)) !== null) {
    const head = value.slice(0, match.index).trim();
    const tail = value.slice(match.index + match[0].length);
    if (head && isVersionSuffix(tail)) return head;
  }
  return value;
};

/**
 * Decorative quotes around a whole title.
 *
 * Applied only when the string is *entirely* wrapped, and only as a matched pair. A per-end strip
 * turns `YOASOBI「夜に駆ける」` into `YOASOBI「夜に駆ける` - unpaired, and no longer recognisable as
 * the artist-plus-title form that `splitArtistAndTitle` handles next.
 */
const WRAPPING_QUOTE_PAIRS: Array<[string, string]> = [
  ['"', '"'], ["'", "'"], ['`', '`'], ['「', '」'], ['『', '』'], ['“', '”'], ['【', '】'],
];

/** Collapses runs of whitespace and trims, so a removed segment does not leave a double space. */
const tidy = (value: string) => value.replace(/\s{2,}/g, ' ').replace(/\s*([,、])\s*/g, '$1 ').trim();

/** True when a bracketed segment is packaging rather than part of the title. */
export const isNoiseSegment = (segment: string): boolean => {
  const value = segment.trim();
  if (!value) return true;
  return NOISE_IN_BRACKETS.some(pattern => pattern.test(value));
};

/** Removes one matched pair of decorative quotes, repeated while a pair remains. */
const wrapStrip = (input: string): string => {
  let value = input.trim();
  for (let guard = 0; guard < 4; guard += 1) {
    const pair = WRAPPING_QUOTE_PAIRS.find(([open, close]) => (
      value.length > 1 && value.startsWith(open) && value.endsWith(close)
    ));
    if (!pair) return value;
    value = value.slice(pair[0].length, value.length - pair[1].length).trim();
  }
  return value;
};

/**
 * Removes packaging from a title.
 *
 * Bracketed noise is dropped whole; everything else is kept, because a bracket can also be the
 * title ("(What's the Story) Morning Glory?"). Only segments matching a known pattern go.
 */
export const cleanSongTitle = (raw: string): string => {
  if (!raw) return '';

  let value = raw;

  // Bracketed segments first: removing them can expose an inline suffix that was hiding behind one.
  for (const pattern of BRACKET_PATTERNS) {
    value = value.replace(pattern, (match, inner: string) => (isNoiseSegment(inner) ? ' ' : match));
  }

  for (const pattern of NOISE_INLINE) {
    value = value.replace(pattern, '');
  }

  value = wrapStrip(value);
  value = tidy(value);

  return value;
};

/**
 * Splits a combined "Artist - Title" string into its parts.
 *
 * YouTube titles are frequently `Artist - Song`, and the channel name is frequently just the artist
 * or a label. When the separator is absent the string is returned as the title with no artist,
 * because guessing is worse than searching on the title alone.
 *
 * Only the first separator is used: a title may legitimately contain a dash afterwards
 * ("King Gnu - 白日 - Live" is already handled by `cleanSongTitle`).
 */
export const splitArtistAndTitle = (raw: string): { artist?: string; title: string } => {
  const value = raw.trim();
  if (!value) return { title: '' };

  // Japanese and Chinese uploads very often use `Channel「Song」` with no dash at all.
  const quoted = value.match(/^(.{1,80}?)\s*[「『【](.+)[」』】]$/);
  if (quoted) {
    const artist = tidy(quoted[1]);
    const title = tidy(quoted[2]);
    if (artist && title) return { artist, title };
  }

  // Require spaces around the dash: "Jay-Z" and "re-zero" are single words, "A - B" is two fields.
  const match = value.match(/^(.{1,80}?)\s+[-–—]\s+(.+)$/);
  if (!match) return { title: value };

  const artist = tidy(match[1]);
  const title = tidy(match[2]);
  if (!artist || !title) return { title: value };
  return { artist, title };
};

/** The fields a search query is built from. Mirrors the subset of `Song` this needs. */
export interface LyricSearchInput {
  title: string;
  artist?: string;
  durationMs?: number;
}

export interface LyricSearchQuery {
  /** What to send as the track name. */
  title: string;
  /** What to send as the artist, when one could be determined. */
  artist?: string;
  /** What to prefer when scoring results. */
  durationMs?: number;
}

/** Letters and digits only, lower case: enough to ask "is this the same name". */
const foldName = (value: string) => value.toLowerCase().replace(/[^\p{Letter}\p{Number}]+/gu, '');

/** Loose "same name" test: equal or one contains the other, after folding. */
const namesResemble = (left?: string, right?: string): boolean => {
  const a = foldName(left || '');
  const b = foldName(right || '');
  if (!a || !b) return false;
  return a === b || (Math.min(a.length, b.length) >= 2 && (a.includes(b) || b.includes(a)));
};

/**
 * Builds the queries worth trying for one song, best guess first.
 *
 * The order matters: version suffixes and packaging go first (so `Song - Remastered 2011` is never
 * mistaken for `Artist - Title`), then the dash split, then each part is cleaned again. When a
 * dash split happened and the song also has an artist of its own, both readings are returned: a
 * YouTube `Artist - Song` upload under a label channel needs the split, while a Spotify title with a
 * dash the markers do not know needs the opposite. Search scoring then decides; the caller tries
 * them in order. A query of `""` is worse than a query of `"【】"`, because the first returns
 * nothing for certain, so a field emptied by cleaning falls back to the uncleaned value.
 */
export const buildLyricSearchQueries = (input: LyricSearchInput): LyricSearchQuery[] => {
  const rawTitle = (input.title || '').trim();
  const rawArtist = (input.artist || '').trim();
  const cleanedArtist = cleanSongTitle(rawArtist) || undefined;

  // `YOASOBI「夜に駆ける」(Official Music Video)` only matches the quoted `Channel「Song」` form once
  // the trailing segment is gone, and cleaning cannot remove it while the string still ends in `」`.
  // So the packaging is cleared first, the split happens on the cleaner string, and each part is
  // cleaned again afterwards.
  const outerCleaned = stripVersionSuffix(cleanSongTitle(rawTitle));
  const unsplitTitle = outerCleaned.length >= 2 ? outerCleaned : rawTitle;
  const split = splitArtistAndTitle(unsplitTitle);

  const finish = (title: string, artist: string | undefined): LyricSearchQuery => {
    let cleanedTitle = stripVersionSuffix(cleanSongTitle(title));
    if (!cleanedTitle) cleanedTitle = rawTitle || rawArtist;
    let finalArtist = artist || undefined;
    // A channel name that merely repeats the title adds nothing and can confuse a matcher.
    if (finalArtist && cleanedTitle && finalArtist.toLowerCase() === cleanedTitle.toLowerCase()) finalArtist = undefined;
    return { title: cleanedTitle, artist: finalArtist, durationMs: input.durationMs };
  };

  const queries: LyricSearchQuery[] = [];
  if (split.artist) {
    const splitQuery = finish(split.title, cleanSongTitle(split.artist) || undefined);
    const unsplitQuery = finish(unsplitTitle, cleanedArtist);
    // The song's own artist naming the *right* half means the left half is the title, the reverse
    // of the usual YouTube shape - try the unsplit reading first then.
    const artistNamesRight = namesResemble(cleanedArtist, split.title) && !namesResemble(cleanedArtist, split.artist);
    queries.push(...(artistNamesRight ? [unsplitQuery, splitQuery] : [splitQuery]));
    if (!artistNamesRight && cleanedArtist && !namesResemble(cleanedArtist, split.artist)) queries.push(unsplitQuery);
  } else {
    queries.push(finish(split.title, cleanedArtist));
  }

  // Distinct queries only: the alternatives are often identical after cleaning.
  const seen = new Set<string>();
  return queries.filter(query => {
    const key = `${query.title}\u0000${query.artist ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/** The single best-guess query for one song (the first of `buildLyricSearchQueries`). */
export const buildLyricSearchQuery = (input: LyricSearchInput): LyricSearchQuery => (
  buildLyricSearchQueries(input)[0]!
);
