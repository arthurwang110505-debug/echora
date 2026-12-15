import { describe, expect, it, vi } from 'vitest';
import {
  MAX_LINKS_PER_PASTE,
  artistFromChannel,
  buildYouTubeLinkSong,
  classifyYouTubeToken,
  isYouTubeLinkPlaceholderTitle,
  lookupYouTubeLink,
  parseYouTubeLinks,
} from './youtubeLinks';

const ID = 'dQw4w9WgXcQ';

describe('classifyYouTubeToken', () => {
  it.each([
    [ID],
    [`https://www.youtube.com/watch?v=${ID}`],
    [`https://youtube.com/watch?v=${ID}&list=PL123&index=4`],
    [`https://m.youtube.com/watch?v=${ID}`],
    [`https://music.youtube.com/watch?v=${ID}&si=abc`],
    [`https://youtu.be/${ID}?si=share-tracking`],
    [`https://www.youtube.com/shorts/${ID}`],
    [`https://www.youtube.com/embed/${ID}`],
    [`https://www.youtube.com/live/${ID}?feature=share`],
    [`https://www.youtube-nocookie.com/embed/${ID}`],
    [`youtube.com/watch?v=${ID}`],
    [`youtu.be/${ID}`],
    [`<https://youtu.be/${ID}>`],
  ])('reads a video id from %s', token => {
    expect(classifyYouTubeToken(token)).toEqual({ kind: 'video', id: ID });
  });

  it('recognises a playlist-only link as such', () => {
    expect(classifyYouTubeToken('https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG')).toEqual({ kind: 'playlist' });
    expect(classifyYouTubeToken('https://music.youtube.com/playlist?list=OLAK5uy_abc')).toEqual({ kind: 'playlist' });
  });

  it.each([
    [`https://example.com/watch?v=${ID}`],
    [`https://youtube.com.evil.test/watch?v=${ID}`],
    ['https://www.youtube.com/@channel'],
    ['https://www.youtube.com/watch?v=short'],
    [`javascript:alert(1)//youtu.be/${ID}`],
    ['hello'],
  ])('rejects %s', token => {
    expect(classifyYouTubeToken(token).kind).toBe('invalid');
  });
});

describe('parseYouTubeLinks', () => {
  it('splits a paste on newlines, spaces and commas and drops duplicates', () => {
    const other = 'o1sUaVJUeB0';
    const parsed = parseYouTubeLinks(`https://youtu.be/${ID}\nhttps://www.youtube.com/watch?v=${other}, ${ID}  nope`);
    expect(parsed.videoIds).toEqual([ID, other]);
    expect(parsed.invalid).toEqual(['nope']);
    expect(parsed.playlistOnly).toBe(0);
  });

  it('caps one paste', () => {
    const ids = Array.from({ length: MAX_LINKS_PER_PASTE + 3 }, (_, index) => `video${String(index).padStart(6, '0')}`);
    const parsed = parseYouTubeLinks(ids.join('\n'));
    expect(parsed.videoIds).toHaveLength(MAX_LINKS_PER_PASTE);
    expect(parsed.truncated).toBe(3);
  });
});

describe('artistFromChannel', () => {
  it('drops the auto-generated and label suffixes, nothing else', () => {
    expect(artistFromChannel('YOASOBI - Topic')).toBe('YOASOBI');
    expect(artistFromChannel('TaylorSwiftVEVO')).toBe('TaylorSwift');
    expect(artistFromChannel('Ayase / YOASOBI')).toBe('Ayase / YOASOBI');
    expect(artistFromChannel('VEVO')).toBe('VEVO');
  });
});

describe('buildYouTubeLinkSong', () => {
  it('builds a playable ytmusic song from the metadata', () => {
    const song = buildYouTubeLinkSong(ID, { title: 'Never Gonna Give You Up', author: 'RickAstleyVEVO' }, 'music');
    expect(song).toMatchObject({
      id: ID,
      audioUrl: ID,
      source: 'ytmusic',
      youtubeVideoKind: 'music',
      title: 'Never Gonna Give You Up',
      artists: [{ name: 'RickAstley' }],
      coverUrl: `https://i.ytimg.com/vi/${ID}/hqdefault.jpg`,
    });
  });

  it('still plays without metadata', () => {
    const song = buildYouTubeLinkSong(ID, null, 'video');
    expect(song.title).toContain(ID);
    expect(song.youtubeVideoKind).toBe('video');
    expect(song.audioUrl).toBe(ID);
  });

  it('recognises the no-metadata placeholder title so it is never searched as a song title', () => {
    expect(isYouTubeLinkPlaceholderTitle(`YouTube · ${ID}`)).toBe(true);
    expect(isYouTubeLinkPlaceholderTitle('Never Gonna Give You Up')).toBe(false);
    expect(isYouTubeLinkPlaceholderTitle('YouTube · too-short')).toBe(false);
  });
});

describe('lookupYouTubeLink', () => {
  const respond = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it('asks the oEmbed route by id', async () => {
    const fetchMock = respond(200, { title: 'Song', author: 'Artist - Topic', thumbnailUrl: null });
    await expect(lookupYouTubeLink(ID, fetchMock)).resolves.toEqual({
      ok: true,
      metadata: { title: 'Song', author: 'Artist - Topic', thumbnailUrl: null },
    });
    expect((fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe(`/api/youtube/oembed?id=${ID}`);
  });

  it('separates "the video cannot play" from "the lookup failed"', async () => {
    await expect(lookupYouTubeLink(ID, respond(404, { code: 'not_found' }))).resolves.toEqual({ ok: false, reason: 'not_found' });
    await expect(lookupYouTubeLink(ID, respond(403, { code: 'not_embeddable' }))).resolves.toEqual({ ok: false, reason: 'not_embeddable' });
    await expect(lookupYouTubeLink(ID, respond(502, { code: 'unavailable' }))).resolves.toEqual({ ok: false, reason: 'unavailable' });
    // The dev server without the route answers the SPA's HTML.
    const html = vi.fn(async () => new Response('<!doctype html>', { status: 200 })) as unknown as typeof fetch;
    await expect(lookupYouTubeLink(ID, html)).resolves.toEqual({ ok: false, reason: 'unavailable' });
    const offline = vi.fn(async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await expect(lookupYouTubeLink(ID, offline)).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });
});
