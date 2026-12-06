import { afterEach, describe, expect, it, vi } from 'vitest';

// `/api/youtube/oembed?id=…` takes an id, never a URL, so it cannot be pointed at another host.

type Handler = (req: unknown, res: unknown) => Promise<void>;

const createResponse = () => {
  const state = { statusCode: 200, headers: {} as Record<string, string>, body: '' };
  const response = {
    get statusCode() { return state.statusCode; },
    set statusCode(value: number) { state.statusCode = value; },
    setHeader: (name: string, value: string) => { state.headers[name.toLowerCase()] = value; },
    end: (payload: string) => { state.body = payload; },
  };
  return { response, state, json: () => JSON.parse(state.body || 'null') };
};

const request = (url: string, headers: Record<string, string> = {}) => ({ method: 'GET', url, headers });
const ID = 'dQw4w9WgXcQ';

const loadHandler = async (): Promise<Handler> => {
  vi.resetModules();
  const module = await import('../../../api/youtube/oembed');
  return (module as { default: Handler }).default;
};

afterEach(() => { vi.unstubAllGlobals(); });

describe('youtube oEmbed proxy', () => {
  it('only ever requests youtube.com/oembed, whatever the caller sends', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ title: 'T', author_name: 'A' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const handler = await loadHandler();

    for (const url of [
      `/api/youtube/oembed?id=${ID}`,
      '/api/youtube/oembed?id=http://169.254.169.254/',
      '/api/youtube/oembed?url=http://169.254.169.254/latest/meta-data',
      `/api/youtube/oembed?id=${ID}&url=http://169.254.169.254/`,
      '/api/youtube/oembed?id=..%2F..%2Fetc',
    ]) {
      await handler(request(url), createResponse().response);
    }

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [upstream] of fetchMock.mock.calls as unknown as [string][]) {
      const url = new URL(upstream);
      expect(url.origin + url.pathname).toBe('https://www.youtube.com/oembed');
      expect(url.searchParams.get('url')).toBe(`https://www.youtube.com/watch?v=${ID}`);
      expect(upstream).not.toContain('169.254');
    }
  });

  it('rejects an invalid id without calling upstream', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const handler = await loadHandler();
    const { response, state, json } = createResponse();
    await handler(request('/api/youtube/oembed?id=nope'), response);
    expect(state.statusCode).toBe(400);
    expect(json().code).toBe('invalid_id');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns title, channel and a YouTube-hosted thumbnail only', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      title: '  YOASOBI「アイドル」 Official Music Video ',
      author_name: 'Ayase / YOASOBI',
      thumbnail_url: `https://i.ytimg.com/vi/${ID}/hqdefault.jpg`,
    }), { status: 200 })));
    const handler = await loadHandler();
    const { response, state, json } = createResponse();
    await handler(request(`/api/youtube/oembed?id=${ID}`), response);
    expect(state.statusCode).toBe(200);
    expect(json()).toEqual({
      videoId: ID,
      title: 'YOASOBI「アイドル」 Official Music Video',
      author: 'Ayase / YOASOBI',
      thumbnailUrl: `https://i.ytimg.com/vi/${ID}/hqdefault.jpg`,
    });
    expect(state.headers['cache-control']).toContain('s-maxage');

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ title: 'T', author_name: 'A', thumbnail_url: 'https://evil.test/a.png' }), { status: 200 })));
    const second = createResponse();
    await (await loadHandler())(request(`/api/youtube/oembed?id=${ID}`), second.response);
    expect(second.json().thumbnailUrl).toBeNull();
  });

  it('maps a non-embeddable video and a missing one to their own codes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Unauthorized', { status: 401 })));
    let result = createResponse();
    await (await loadHandler())(request(`/api/youtube/oembed?id=${ID}`), result.response);
    expect(result.state.statusCode).toBe(403);
    expect(result.json().code).toBe('not_embeddable');

    vi.stubGlobal('fetch', vi.fn(async () => new Response('Not Found', { status: 404 })));
    result = createResponse();
    await (await loadHandler())(request(`/api/youtube/oembed?id=${ID}`), result.response);
    expect(result.state.statusCode).toBe(404);
    expect(result.json().code).toBe('not_found');

    vi.stubGlobal('fetch', vi.fn(async () => new Response('oops', { status: 500 })));
    result = createResponse();
    await (await loadHandler())(request(`/api/youtube/oembed?id=${ID}`), result.response);
    expect(result.state.statusCode).toBe(502);
    expect(result.json().code).toBe('unavailable');
  });

  it('refuses a browser page on another site', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { response, state } = createResponse();
    await (await loadHandler())(request(`/api/youtube/oembed?id=${ID}`, { origin: 'https://evil.test', host: 'echora.app' }), response);
    expect(state.statusCode).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
