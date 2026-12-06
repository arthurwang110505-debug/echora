// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Song } from '@echora/core';
import YouTubeLinkPanel from './YouTubeLinkPanel';
import { useYouTubeLinksStore } from '../store/youtubeLinks';
import type { YouTubeLinkLookup } from '../utils/youtubeLinks';

const A = 'dQw4w9WgXcQ';
const B = 'o1sUaVJUeB0';

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  window.localStorage.clear();
  useYouTubeLinksStore.getState().clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  host?.remove();
  host = null;
});

const mount = async (onPlay: (song: Song, queue: Song[]) => void, lookup: (id: string) => Promise<YouTubeLinkLookup>) => {
  await act(async () => {
    root!.render(<YouTubeLinkPanel onPlay={onPlay} lookup={lookup} />);
  });
};

const paste = async (text: string) => {
  const textarea = host!.querySelector('textarea')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(textarea, text);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const submit = async () => {
  await act(async () => {
    host!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
};

const button = (label: string) => Array.from(host!.querySelectorAll('button')).find(item => item.textContent?.includes(label))!;

describe('YouTubeLinkPanel', () => {
  it('turns a pasted link into a playing song with its title', async () => {
    const onPlay = vi.fn();
    const lookup = vi.fn(async (): Promise<YouTubeLinkLookup> => ({ ok: true, metadata: { title: 'Never Gonna Give You Up', author: 'Rick Astley - Topic' } }));
    await mount(onPlay, lookup);

    await paste(`https://youtu.be/${A}?si=x`);
    await submit();

    expect(lookup).toHaveBeenCalledWith(A);
    expect(onPlay).toHaveBeenCalledTimes(1);
    const [song, queue] = onPlay.mock.calls[0] as [Song, Song[]];
    expect(song).toMatchObject({ id: A, audioUrl: A, source: 'ytmusic', youtubeVideoKind: 'music', title: 'Never Gonna Give You Up', artists: [{ name: 'Rick Astley' }] });
    expect(queue.map(item => item.id)).toEqual([A]);
    expect(useYouTubeLinksStore.getState().songs.map(item => item.id)).toEqual([A]);
    // The input clears so the next paste starts fresh.
    expect(host!.querySelector('textarea')!.value).toBe('');
  });

  it('adds in video mode when that is picked', async () => {
    const onPlay = vi.fn();
    await mount(onPlay, async () => ({ ok: true, metadata: { title: 'Talk', author: 'Channel' } }));

    await act(async () => { button('影片').click(); });
    await paste(A);
    await submit();

    expect((onPlay.mock.calls[0][0] as Song).youtubeVideoKind).toBe('video');
  });

  it('skips videos that cannot play and still plays the rest', async () => {
    const onPlay = vi.fn();
    await mount(onPlay, async id => (id === A ? { ok: false, reason: 'not_embeddable' } : { ok: true, metadata: { title: 'B', author: 'b' } }));

    await paste(`${A}\n${B}\nhttps://www.youtube.com/playlist?list=PL1`);
    await submit();

    expect(onPlay).toHaveBeenCalledTimes(1);
    expect((onPlay.mock.calls[0][0] as Song).id).toBe(B);
    const status = host!.querySelector('[role="status"]')!.textContent || '';
    expect(status).toContain(A);
    expect(status).toContain('播放清單');
  });

  it('keeps a video whose title could not be read', async () => {
    const onPlay = vi.fn();
    await mount(onPlay, async () => ({ ok: false, reason: 'unavailable' }));

    await paste(A);
    await submit();

    expect(onPlay).toHaveBeenCalledTimes(1);
    expect((onPlay.mock.calls[0][0] as Song).title).toContain(A);
  });

  it('explains a paste with no video link and plays nothing', async () => {
    const onPlay = vi.fn();
    const lookup = vi.fn();
    await mount(onPlay, lookup);

    await paste('https://example.com/watch?v=dQw4w9WgXcQ');
    await submit();

    expect(lookup).not.toHaveBeenCalled();
    expect(onPlay).not.toHaveBeenCalled();
    expect(host!.querySelector('[role="status"]')!.textContent).toContain('不是 YouTube 影片連結');
  });
});
