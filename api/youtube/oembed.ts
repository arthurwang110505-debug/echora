import type { IncomingMessage } from 'node:http';
import { respond, methodNotAllowed, type ApiResponse } from '../_lib/http';
import { RateLimiter, clientKey } from '../_lib/limits';
import { isAllowedRequest, requestHostname } from '../_lib/origin';

type ApiRequest = IncomingMessage & { method?: string };

// api/youtube/oembed.ts
//
// Title and channel for one pasted YouTube link: `/api/youtube/oembed?id=dQw4w9WgXcQ`.
//
// The 「YouTube 連結」 source plays a pasted video through the IFrame player, which needs only the
// 11-character id. The title and channel are what lyric matching searches with, and YouTube's
// public oEmbed endpoint gives both without an API key and without touching the Data API quota
// that search already rations to 100 calls a day. The browser cannot call it directly (no CORS),
// hence this route.
//
// Same narrow shape as `api/lyrics/amll.ts`: the client sends an id, never a URL, and this handler
// builds the one upstream URL it will ever request. A `?url=` parameter here would turn a metadata
// lookup into a server-side request forgery primitive.

const OEMBED_ENDPOINT = 'https://www.youtube.com/oembed';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const UPSTREAM_TIMEOUT_MS = 6_000;
/** oEmbed answers are a few hundred bytes; anything far larger is not an oEmbed answer. */
const MAX_BODY_BYTES = 64_000;

// A pasted list is at most a few dozen links; this is about one client not looping, not about cost.
const limiter = new RateLimiter(60, 60_000);

/** A video's title and channel change rarely; let the CDN answer repeat pastes of popular links. */
const HIT_CACHE_HEADER = 'public, s-maxage=86400, stale-while-revalidate=604800';
/** Private/removed videos can come back, so a miss is cached for less. */
const MISS_CACHE_HEADER = 'public, s-maxage=600, stale-while-revalidate=3600';

/** Exported for the test asserting that no input reaches any other host. */
export const buildOEmbedUrl = (videoId: string): string | null => {
  if (!VIDEO_ID.test(videoId)) return null;
  const url = new URL(OEMBED_ENDPOINT);
  url.searchParams.set('url', `https://www.youtube.com/watch?v=${videoId}`);
  url.searchParams.set('format', 'json');
  return url.origin === 'https://www.youtube.com' ? url.toString() : null;
};

const text = (value: unknown, max = 300): string => (
  typeof value === 'string' ? value.trim().slice(0, max) : ''
);

// The handler proper. Exported only through the guarded wrapper below.
async function handleOEmbed(request: ApiRequest, response: ApiResponse) {
  if (request.method !== 'GET') return methodNotAllowed(response, 'GET');

  const headers = request.headers as Record<string, string | string[] | undefined>;
  if (!isAllowedRequest(headers.origin, { sameOrigin: requestHostname(headers), allowMissingOrigin: true })) {
    return respond(response, 403, { error: '不允許的來源。' });
  }

  const { allowed, retryAfterSeconds } = limiter.take(clientKey(headers, request.socket?.remoteAddress || 'unknown'));
  if (!allowed) {
    response.setHeader('Retry-After', String(retryAfterSeconds));
    return respond(response, 429, { error: '請求過於頻繁，請稍後再試。', code: 'rate_limited' });
  }

  let videoId = '';
  try {
    videoId = (new URL(request.url || '/', 'http://localhost').searchParams.get('id') || '').trim();
  } catch {
    // Falls through to the validation below.
  }

  const upstreamUrl = buildOEmbedUrl(videoId);
  if (!upstreamUrl) return respond(response, 400, { error: '不是有效的 YouTube 影片編號。', code: 'invalid_id' });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const upstream = await fetch(upstreamUrl, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
      redirect: 'error',
    });

    // oEmbed answers 401/403 for a video whose owner turned off embedding - which is exactly the set
    // the IFrame player cannot play either, so it is reported as its own case, not as "not found".
    if (upstream.status === 401 || upstream.status === 403) {
      response.setHeader('Cache-Control', MISS_CACHE_HEADER);
      return respond(response, 403, { error: '這部影片不允許嵌入播放。', code: 'not_embeddable' });
    }
    if (upstream.status === 400 || upstream.status === 404) {
      response.setHeader('Cache-Control', MISS_CACHE_HEADER);
      return respond(response, 404, { error: '找不到這部影片，可能是私人或已移除。', code: 'not_found' });
    }
    if (!upstream.ok) {
      console.error('[YouTube oEmbed] upstream failed', { status: upstream.status });
      return respond(response, 502, { error: `YouTube 暫時無法使用（HTTP ${upstream.status}）。`, code: 'unavailable' });
    }

    const body = await upstream.text();
    if (body.length > MAX_BODY_BYTES) {
      return respond(response, 502, { error: 'YouTube 回應格式不正確。', code: 'unavailable' });
    }
    const data = JSON.parse(body) as Record<string, unknown>;
    const title = text(data.title);
    if (!title) return respond(response, 502, { error: 'YouTube 回應格式不正確。', code: 'unavailable' });

    const thumbnail = text(data.thumbnail_url, 500);
    response.setHeader('Cache-Control', HIT_CACHE_HEADER);
    return respond(response, 200, {
      videoId,
      title,
      author: text(data.author_name, 200),
      // Only ever a YouTube image host; anything else is dropped rather than rendered.
      thumbnailUrl: /^https:\/\/i\d*\.ytimg\.com\//.test(thumbnail) ? thumbnail : null,
    });
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError';
    console.error('[YouTube oEmbed] proxy error', error instanceof Error ? error.message : error);
    return respond(response, aborted ? 504 : 502, { error: aborted ? 'YouTube 回應逾時。' : 'YouTube 暫時無法使用。', code: 'unavailable' });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Guarded entry point. Anything that escapes `handleOEmbed` before its own try/catch (origin
 * check, rate limiter, a platform runtime fault) used to surface as the platform's bare
 * `FUNCTION_INVOCATION_FAILED` 500 page — which the client cannot parse into a reason, so the
 * paste flow silently fell back to a placeholder title. Always answer with the structured
 * `unavailable` shape the client already knows how to show.
 */
export default async function handler(request: ApiRequest, response: ApiResponse) {
  try {
    await handleOEmbed(request, response);
  } catch (error) {
    console.error('[YouTube oEmbed] unhandled error', error instanceof Error ? error.message : error);
    try {
      respond(response, 502, { error: 'YouTube 暫時無法使用。', code: 'unavailable' });
    } catch {
      // The response is already ended (or the platform tore it down); nothing left to send on.
    }
  }
}
