import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchLrcLibLyrics, processLrcLibTrack, searchLrcLib } from './lrclib';

afterEach(() => { vi.unstubAllGlobals(); });

describe('LRCLib lyric availability', () => {
  it('marks instrumental tracks without fabricating a lyric line', () => {
    const result = processLrcLibTrack({
      id: 1,
      name: 'Instrumental',
      artistName: 'Echora',
      duration: 180,
      instrumental: true,
    });

    expect(result).toMatchObject({ availability: 'instrumental', lines: [] });
  });

  it('marks tracks without lyric text as unavailable', () => {
    const result = processLrcLibTrack({
      id: 2,
      name: 'No lyrics',
      artistName: 'Echora',
      duration: 180,
      instrumental: false,
    });

    expect(result).toMatchObject({ availability: 'unavailable', lines: [] });
  });
});

describe('LRCLib search selection', () => {
  const searchResponse = (tracks: Array<Record<string, unknown>>) => new Response(JSON.stringify(tracks));

  it('cleans the query before it reaches the API', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(String(url));
      if (String(url).includes('/api/get')) return new Response('{}', { status: 404 });
      return searchResponse([]);
    }));

    await fetchLrcLibLyrics({ trackName: '夜に駆ける (Official Video)', artistName: 'YOASOBI - Topic', duration: 261 });

    // The exact-match call must carry the song, not the video's packaging.
    expect(urls[0]).toContain('track_name=%E5%A4%9C%E3%81%AB%E9%A7%86%E3%81%91%E3%82%8B');
    expect(urls[0]).toContain('artist_name=YOASOBI');
    expect(urls[0]).not.toContain('Official');
    expect(urls[0]).not.toContain('Topic');
    vi.unstubAllGlobals();
  });

  it('picks the recording that agrees, not the first result', async () => {
    // The live shape of the bug: a cover is listed first and it does have synced lyrics.
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/get')) return new Response('{}', { status: 404 });
      return searchResponse([
        { id: 1, name: '夜に駆ける', artistName: 'Piano Cover Channel', duration: 240, syncedLyrics: '[00:00.00] cover' },
        { id: 2, name: '夜に駆ける', artistName: 'YOASOBI', duration: 261, syncedLyrics: '[00:00.00] real' },
      ]);
    }));

    const result = await fetchLrcLibLyrics({ trackName: '夜に駆ける', artistName: 'YOASOBI', duration: 261 });

    expect(result?.artist).toBe('YOASOBI');
    expect(result?.lines[0]?.fullText).toBe('real');
    vi.unstubAllGlobals();
  });

  it('returns nothing rather than a confident wrong answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/get')) return new Response('{}', { status: 404 });
      return searchResponse([{ id: 1, name: '紅蓮華', artistName: 'LiSA', duration: 240, syncedLyrics: '[00:00.00] other song' }]);
    }));

    expect(await fetchLrcLibLyrics({ trackName: '夜に駆ける', artistName: 'YOASOBI', duration: 261 })).toBeNull();
    vi.unstubAllGlobals();
  });

  it('still returns an exact match without consulting search', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      id: 9, name: '夜に駆ける', artistName: 'YOASOBI', duration: 261, syncedLyrics: '[00:01.00] line',
    })));
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchLrcLibLyrics({ trackName: '夜に駆ける', artistName: 'YOASOBI', duration: 261 });

    expect(result?.lines[0]?.fullText).toBe('line');
    // One request: the exact-match endpoint answered, so search is never reached.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('keeps working when the query has no artist', async () => {
    // `/api/get` requires an artist, so this necessarily goes through search.
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/get')) return new Response('{}', { status: 404 });
      return searchResponse([{ id: 3, name: '夜に駆ける', artistName: 'YOASOBI', duration: 261, syncedLyrics: '[00:00.00] ok' }]);
    }));

    const result = await fetchLrcLibLyrics({ trackName: '夜に駆ける', artistName: '' });
    expect(result?.lines[0]?.fullText).toBe('ok');
    vi.unstubAllGlobals();
  });

  it('treats a non-array search response as no results', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/get')) return new Response('{}', { status: 404 });
      return new Response(JSON.stringify({ error: 'rate limited' }));
    }));

    expect(await fetchLrcLibLyrics({ trackName: '夜に駆ける', artistName: 'YOASOBI' })).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe('LRCLib finding songs it has', () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it('sends a remastered Spotify title as the song and its real artist', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(String(url));
      return json({ id: 1, name: 'Bohemian Rhapsody', artistName: 'Queen', duration: 354, syncedLyrics: '[00:01.00] Is this the real life' });
    }));

    const result = await fetchLrcLibLyrics({ trackName: 'Bohemian Rhapsody - Remastered 2011', artistName: 'Queen', duration: 354 });

    const params = new URL(urls[0]!).searchParams;
    expect(params.get('track_name')).toBe('Bohemian Rhapsody');
    expect(params.get('artist_name')).toBe('Queen');
    expect(result?.lines[0]?.fullText).toBe('Is this the real life');
  });

  it('falls back to a title-only search when LRCLIB spells the artist differently', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(String(url));
      const params = new URL(String(url)).searchParams;
      if (String(url).includes('/api/get')) return json({}, 404);
      // Any request that mentions the localized artist finds nothing, as on the live API.
      if (params.get('artist_name') || params.get('q')?.includes('周杰倫')) return json([]);
      return json([{ id: 7, name: '告白氣球', artistName: 'Jay Chou', duration: 215, syncedLyrics: '[00:01.00] 塞納河畔' }]);
    }));

    const result = await fetchLrcLibLyrics({ trackName: '告白氣球', artistName: '周杰倫', duration: 215 });

    expect(result?.lines[0]?.fullText).toBe('塞納河畔');
    expect(urls.some(url => { const p = new URL(url).searchParams; return p.get('track_name') === '告白氣球' && !p.get('artist_name'); })).toBe(true);
  });

  it('moves on when one search request fails', async () => {
    let searches = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/get')) return json({}, 404);
      searches += 1;
      if (searches === 1) return json({ message: 'server error' }, 500);
      return json([{ id: 3, name: '夜に駆ける', artistName: 'YOASOBI', duration: 261, syncedLyrics: '[00:00.00] ok' }]);
    }));

    const result = await fetchLrcLibLyrics({ trackName: '夜に駆ける', artistName: 'YOASOBI', duration: 261 });
    expect(result?.lines[0]?.fullText).toBe('ok');
  });

  it('stops searching once a result is clearly right', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('/api/get')) return json({}, 404);
      return json([{ id: 3, name: '夜に駆ける', artistName: 'YOASOBI', duration: 261, syncedLyrics: '[00:00.00] ok' }]);
    });
    vi.stubGlobal('fetch', fetchMock);

    await fetchLrcLibLyrics({ trackName: '夜に駆ける', artistName: 'YOASOBI', duration: 261 });
    // The exact-match miss plus the first (fielded) search.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('searches on when the exact match exists but has no lyric text', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/get')) return json({ id: 1, name: '夜に駆ける', artistName: 'YOASOBI', duration: 261, instrumental: false });
      return json([{ id: 2, name: '夜に駆ける', artistName: 'YOASOBI', duration: 261, syncedLyrics: '[00:00.00] found' }]);
    }));

    const result = await fetchLrcLibLyrics({ trackName: '夜に駆ける', artistName: 'YOASOBI', duration: 261 });
    expect(result?.lines[0]?.fullText).toBe('found');
  });
});

describe('searchLrcLib', () => {
  it('sends the listener\'s query as free text and returns the records', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify([{ id: 1, name: '晴天', artistName: '周杰倫', duration: 269, syncedLyrics: '[00:01.00] a' }]));
    }));

    const results = await searchLrcLib('  晴天 周杰倫 ');

    expect(new URL(urls[0]!).searchParams.get('q')).toBe('晴天 周杰倫');
    expect(results.map(track => track.id)).toEqual([1]);
  });

  it('does not call the API for an empty query', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await searchLrcLib('   ')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws on a failed request so the panel can say so', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    await expect(searchLrcLib('晴天')).rejects.toThrow('500');
  });

  it('cancels through the caller\'s signal', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    })));
    const controller = new AbortController();
    const pending = searchLrcLib('晴天', { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow('Aborted');
  });
});
