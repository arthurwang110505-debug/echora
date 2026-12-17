// packages/web/src/api/youtubeOembed.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import handler, { buildOEmbedUrl } from '@api/youtube/oembed';

const makeReqRes = (url: string) => {
  const req = {
    method: 'GET',
    url,
    headers: { host: 'localhost' },
    socket: { remoteAddress: '127.0.0.1' },
  } as never;
  const headers = new Map<string, string>();
  const res = {
    statusCode: 200,
    body: '',
    setHeader(name: string, value: string) { headers.set(name, value); },
    end(body?: string) { this.body = body ?? ''; },
    headers,
  };
  return { req, res };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildOEmbedUrl', () => {
  it('only ever targets the youtube.com oEmbed endpoint with a watch URL', () => {
    const url = buildOEmbedUrl('dQw4w9WgXcQ');
    expect(url).toContain('https://www.youtube.com/oembed?');
    expect(url).toContain('url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ');
    expect(buildOEmbedUrl('not-an-id')).toBeNull();
    expect(buildOEmbedUrl('https://evil.example/watch?v=dQw4w9WgXcQ')).toBeNull();
  });
});

describe('youtube oEmbed handler', () => {
  it('returns title/author/thumbnail for a healthy upstream answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      title: 'Rick Astley - Never Gonna Give You Up',
      author_name: 'Rick Astley',
      thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    const { req, res } = makeReqRes('/api/youtube/oembed?id=dQw4w9WgXcQ');
    await handler(req, res as never);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({
      videoId: 'dQw4w9WgXcQ',
      title: 'Rick Astley - Never Gonna Give You Up',
      author: 'Rick Astley',
      thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    });
  });

  it('maps upstream failures to structured codes the client can show', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404 })));
    const missing = makeReqRes('/api/youtube/oembed?id=dQw4w9WgXcQ');
    await handler(missing.req, missing.res as never);
    expect(missing.res.statusCode).toBe(404);
    expect(JSON.parse(missing.res.body).code).toBe('not_found');

    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 500 })));
    const broken = makeReqRes('/api/youtube/oembed?id=dQw4w9WgXcQ');
    await handler(broken.req, broken.res as never);
    expect(broken.res.statusCode).toBe(502);
    expect(JSON.parse(broken.res.body).code).toBe('unavailable');
  });

  it('rejects an invalid id without calling upstream', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { req, res } = makeReqRes('/api/youtube/oembed?id=../../etc');
    await handler(req, res as never);
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe('invalid_id');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
