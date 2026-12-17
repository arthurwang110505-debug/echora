import type { Song, YouTubeVideoKind } from '@echora/core';

// src/utils/youtubeLinks.ts
//
// The 「YouTube 連結」 source: the listener pastes one or more YouTube links and Echora plays them
// through the same IFrame player the YouTube Music source uses. Nothing here needs an account or
// the Data API - playback only needs the 11-character video id, and the title/channel (used for
// lyric matching) come from the `/api/youtube/oembed` route.

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** The hosts a pasted link may point at. Anything else is not a YouTube link, whatever its `?v=`. */
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'youtu.be',
]);

/** One paste is a handful of songs, not an import: a bound keeps the metadata burst polite. */
export const MAX_LINKS_PER_PASTE = 25;

export interface ParsedYouTubeLinks {
  /** Distinct video ids, in paste order. */
  videoIds: string[];
  /** Links that name a playlist but no video (`/playlist?list=…`). Those need the Data API. */
  playlistOnly: number;
  /** Tokens that are not YouTube links at all. */
  invalid: string[];
  /** Ids dropped because the paste was longer than `MAX_LINKS_PER_PASTE`. */
  truncated: number;
}

const toUrl = (token: string): URL | null => {
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(token) ? token : `https://${token}`;
  try {
    return new URL(candidate);
  } catch {
    return null;
  }
};

type TokenResult = { kind: 'video'; id: string } | { kind: 'playlist' } | { kind: 'invalid' };

/** Classifies one pasted token: a bare id, a watch/short/embed/shorts/live link, or neither. */
export const classifyYouTubeToken = (raw: string): TokenResult => {
  const token = raw.trim().replace(/^[<("'「]+|[>)"'」]+$/g, '');
  if (!token) return { kind: 'invalid' };
  if (VIDEO_ID.test(token)) return { kind: 'video', id: token };

  const url = toUrl(token);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return { kind: 'invalid' };
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (!YOUTUBE_HOSTS.has(host)) return { kind: 'invalid' };

  const segments = url.pathname.split('/').filter(Boolean);
  const candidate = host === 'youtu.be'
    ? segments[0]
    : url.searchParams.get('v') || (['embed', 'shorts', 'live', 'v'].includes(segments[0] ?? '') ? segments[1] : null);
  if (candidate && VIDEO_ID.test(candidate)) return { kind: 'video', id: candidate };
  if (url.searchParams.get('list')) return { kind: 'playlist' };
  return { kind: 'invalid' };
};

/** Splits a paste (newlines, spaces, commas - whatever came out of the clipboard) into video ids. */
export const parseYouTubeLinks = (text: string): ParsedYouTubeLinks => {
  const seen = new Set<string>();
  const videoIds: string[] = [];
  const invalid: string[] = [];
  let playlistOnly = 0;
  let truncated = 0;

  for (const token of text.split(/[\s,，、]+/)) {
    if (!token.trim()) continue;
    const result = classifyYouTubeToken(token);
    if (result.kind === 'playlist') { playlistOnly += 1; continue; }
    if (result.kind === 'invalid') { invalid.push(token.length > 60 ? `${token.slice(0, 57)}…` : token); continue; }
    if (seen.has(result.id)) continue;
    seen.add(result.id);
    if (videoIds.length >= MAX_LINKS_PER_PASTE) { truncated += 1; continue; }
    videoIds.push(result.id);
  }

  return { videoIds, playlistOnly, invalid, truncated };
};

export interface YouTubeLinkMetadata {
  title: string;
  author: string;
  thumbnailUrl?: string | null;
}

export type YouTubeLinkLookup =
  | { ok: true; metadata: YouTubeLinkMetadata }
  /**
   * `not_found` / `not_embeddable` are answers about the video: the IFrame player cannot play it.
   * `unavailable` is about the lookup (offline, proxy not deployed, rate limit): the video may well
   * play, it just has no title yet.
   */
  | { ok: false; reason: 'not_found' | 'not_embeddable' | 'unavailable' };

const LOOKUP_TIMEOUT_MS = 8_000;

export const lookupYouTubeLink = async (
  videoId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<YouTubeLinkLookup> => {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS) : null;
  try {
    const response = await fetchImpl(`/api/youtube/oembed?id=${encodeURIComponent(videoId)}`, {
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    });
    const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (response.ok && payload && typeof payload.title === 'string' && payload.title.trim()) {
      return {
        ok: true,
        metadata: {
          title: payload.title.trim(),
          author: typeof payload.author === 'string' ? payload.author.trim() : '',
          thumbnailUrl: typeof payload.thumbnailUrl === 'string' ? payload.thumbnailUrl : null,
        },
      };
    }
    const code = payload && typeof payload.code === 'string' ? payload.code : '';
    if (code === 'not_found' || code === 'not_embeddable') return { ok: false, reason: code };
    return { ok: false, reason: 'unavailable' };
  } catch {
    return { ok: false, reason: 'unavailable' };
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * The channel name as an artist.
 *
 * YouTube's auto-generated music channels are named "<Artist> - Topic", and many label channels end
 * in "VEVO" ("TaylorSwiftVEVO"). Neither suffix is part of the artist, and both would miss in a
 * lyric search. Only the display/search artist changes; nothing is guessed beyond the suffix.
 */
export const artistFromChannel = (channel: string): string => (
  channel
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/(\S)VEVO$/, '$1')
    .trim()
);

export const youtubeThumbnail = (videoId: string) => `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

/** Marks a song as added through the link source, so its id can never collide with a library id. */
export const YOUTUBE_LINK_ARTIST_ID = 'youtube-link';

/**
 * A pasted video as a playable song.
 *
 * `kind` decides how the player treats it: `'music'` gets lyric matching and the stage (the reason
 * most people paste a song here), `'video'` plays the video itself with no lyrics - right for a
 * lecture or a vlog. Without metadata the title is a placeholder; the video still plays.
 */
/** True for the synthetic title used when the metadata lookup failed — it names no song, so it must never be searched as one. */
export const isYouTubeLinkPlaceholderTitle = (title: string): boolean => /^YouTube · [A-Za-z0-9_-]{11}$/.test(title.trim());

export const buildYouTubeLinkSong = (
  videoId: string,
  metadata: YouTubeLinkMetadata | null,
  kind: Extract<YouTubeVideoKind, 'music' | 'video'>,
): Song => ({
  id: videoId,
  title: metadata?.title || `YouTube · ${videoId}`,
  artists: [{ id: YOUTUBE_LINK_ARTIST_ID, name: artistFromChannel(metadata?.author || '') || 'YouTube' }],
  coverUrl: metadata?.thumbnailUrl || youtubeThumbnail(videoId),
  source: 'ytmusic',
  // The IFrame player wants the bare id, not a URL.
  audioUrl: videoId,
  youtubeVideoKind: kind,
});
