// LRCLib Provider - Zero-config free lyrics API (https://lrclib.net)
import type { LyricData, Line } from '../types';
import { parseLRC } from '../lyrics/parser';
import { buildLyricSearchQueries } from '../lyrics/songTitle';
import { pickBestCandidate } from '../lyrics/matchScore';

export interface LrcLibTrack {
  id: number;
  name: string;
  artistName: string;
  albumName?: string;
  duration: number;
  instrumental: boolean;
  plainLyrics?: string;
  syncedLyrics?: string;
}

const LRCLIB_TIMEOUT_MS = 8000;

const fetchLrcLib = async (url: string, attempt = 0, signal?: AbortSignal): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LRCLIB_TIMEOUT_MS);
  // A caller's signal (the listener typed a new query) cancels the request as well as the timeout.
  const forwardAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (response.status === 429 && attempt < 1 && !signal?.aborted) {
      await new Promise(resolve => setTimeout(resolve, 800));
      return fetchLrcLib(url, attempt + 1, signal);
    }
    return response;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
};

/**
 * One LRCLIB free-text search, for the listener's own search box in the lyrics panel.
 *
 * Unlike `fetchLrcLibLyrics` this does not choose: it returns what LRCLIB returns, so the listener
 * can pick the record they recognise when the automatic match found nothing or the wrong one. A
 * network failure or a non-OK status throws, so the panel can tell "nothing found" from "could not
 * search"; aborting through `signal` rejects with the abort error.
 */
export async function searchLrcLib(query: string, options: { signal?: AbortSignal } = {}): Promise<LrcLibTrack[]> {
  const q = query.trim();
  if (!q) return [];
  const res = await fetchLrcLib(`https://lrclib.net/api/search?${new URLSearchParams({ q }).toString()}`, 0, options.signal);
  if (!res.ok) throw new Error(`LRCLIB search failed (${res.status})`);
  const results: unknown = await res.json();
  if (!Array.isArray(results)) return [];
  return (results as LrcLibTrack[]).filter(track => track && typeof track.name === 'string');
}

/** A search result this good ends the search: nothing a further request finds can beat it by much. */
const CONFIDENT_SCORE = 0.9;

/**
 * Fetches lyrics for one song.
 *
 * The failure this is shaped around is two-sided. Returning the *wrong* lyrics confidently is the
 * old bug: the search results are scored rather than taken in order (`pickBestCandidate` prefers the
 * recording whose duration, title and artist agree). Reporting "no lyrics" for a song LRCLIB has is
 * the other, and it had three causes, each fixed here:
 *
 *   1. The query. `buildLyricSearchQueries` strips video packaging and Spotify version suffixes
 *      (`Song - Remastered 2011` used to become title "Remastered 2011" by artist "Song"), and
 *      returns an alternative reading when a dash is ambiguous.
 *   2. One search only. `q=<title> <artist>` returns nothing at all when LRCLIB spells the artist
 *      differently (周杰倫 / Jay Chou, a label channel name). Searches now go from precise to
 *      broad - fielded title+artist, free text, title alone, then the alternative reading - and a
 *      failed or empty request moves on to the next one instead of ending the lookup.
 *   3. Scoring a long music video's duration as a mismatch (see matchScore.ts).
 *
 * `duration` is in seconds, matching the API. Not every caller has one; without it, scoring falls
 * back to title and artist, which is weaker but still better than position in a list.
 */
export async function fetchLrcLibLyrics(params: {
  trackName: string;
  artistName: string;
  albumName?: string;
  duration?: number;
}): Promise<LyricData | null> {
  try {
    const queries = buildLyricSearchQueries({
      title: params.trackName,
      artist: params.artistName,
      durationMs: params.duration ? params.duration * 1000 : undefined,
    });
    const primary = queries[0]!;
    const scoringQueries = queries.map(query => ({ title: query.title, artist: query.artist, duration: params.duration }));

    // `/api/get` is the exact-match endpoint and needs an artist; omitting it would 400 rather
    // than search. One request when it hits, which for a clean Spotify title is most of the time.
    const exactArtist = primary.artist || params.artistName || '';
    if (exactArtist) {
      const query = new URLSearchParams();
      query.set('track_name', primary.title);
      query.set('artist_name', exactArtist);
      if (params.albumName) query.set('album_name', params.albumName);
      if (params.duration) query.set('duration', Math.round(params.duration).toString());

      const res = await fetchLrcLib(`https://lrclib.net/api/get?${query.toString()}`);
      if (res.ok) {
        const data: LrcLibTrack = await res.json();
        const exact = processLrcLibTrack(data);
        // A record without lyric text is not the end of the lookup: search may find a sibling
        // record (another album, another upload) that has them.
        if (exact && (exact.lines.length > 0 || exact.availability === 'instrumental')) return exact;
      }
    }

    // It answers 404 whenever any field differs, which for a YouTube-derived title is most of the
    // time. Search, from the most precise request to the broadest, and choose deliberately.
    const searches: URLSearchParams[] = [];
    const addSearch = (fields: Record<string, string | undefined>) => {
      const entries = Object.entries(fields).filter((entry): entry is [string, string] => Boolean(entry[1]?.trim()));
      if (entries.length === 0) return;
      const search = new URLSearchParams(entries);
      if (!searches.some(existing => existing.toString() === search.toString())) searches.push(search);
    };
    if (primary.artist) addSearch({ track_name: primary.title, artist_name: primary.artist });
    addSearch({ q: [primary.title, primary.artist].filter(Boolean).join(' ').trim() });
    addSearch({ track_name: primary.title });
    for (const alternative of queries.slice(1)) {
      if (alternative.artist) addSearch({ track_name: alternative.title, artist_name: alternative.artist });
      addSearch({ track_name: alternative.title });
    }

    const candidates = new Map<string, LrcLibTrack>();
    let best: ReturnType<typeof pickBestCandidate<LrcLibTrack>> = null;
    for (const search of searches) {
      let results: unknown;
      try {
        const searchRes = await fetchLrcLib(`https://lrclib.net/api/search?${search.toString()}`);
        if (!searchRes.ok) continue;
        results = await searchRes.json();
      } catch (error) {
        console.warn('[LrcLib] Search request failed:', error);
        continue;
      }
      if (!Array.isArray(results)) continue;
      for (const track of results as LrcLibTrack[]) {
        const key = track.id !== undefined ? String(track.id) : `${track.name}\u0000${track.artistName}\u0000${track.duration}`;
        candidates.set(key, track);
      }
      best = pickBestCandidate([...candidates.values()] as LrcLibTrack[], scoringQueries);
      if (best && best.score >= CONFIDENT_SCORE) break;
    }

    if (!best) {
      // No confident match. Reporting `unavailable` is honest; the old fallback here showed the
      // first result's lyrics, which for a common title is routinely a different song.
      if (candidates.size > 0) console.warn('[LrcLib] No confident lyric match', { candidates: candidates.size });
      return null;
    }

    return processLrcLibTrack(best.candidate);
  } catch (error) {
    console.warn('[LrcLib] Failed to fetch lyrics:', error);
    return null;
  }
}

export function processLrcLibTrack(track: LrcLibTrack): LyricData | null {
  if (track.instrumental) {
    return {
      lines: [],
      title: track.name,
      artist: track.artistName,
      availability: 'instrumental',
    };
  }

  const rawLrc = track.syncedLyrics || track.plainLyrics;
  if (!rawLrc) {
    return {
      lines: [],
      title: track.name,
      artist: track.artistName,
      availability: 'unavailable',
    };
  }

  const parsedLines = parseLRC(rawLrc);
  const formattedLines: Line[] = parsedLines.map((line, idx) => {
    const nextLine = parsedLines[idx + 1];
    const endTime = nextLine ? nextLine.time : line.time + 5;
    return {
      fullText: line.text,
      startTime: line.time * 1000, // convert to ms
      endTime: endTime * 1000,
      words: [
        {
          text: line.text,
          startTime: line.time * 1000,
          endTime: endTime * 1000,
        },
      ],
    };
  });

  return {
    lines: formattedLines,
    title: track.name,
    artist: track.artistName,
    isWordByWord: false,
    availability: formattedLines.length ? 'available' : 'unavailable',
    origin: 'lrclib',
  };
}
