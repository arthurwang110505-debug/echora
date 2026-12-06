// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildYouTubeLinkSong } from '../utils/youtubeLinks';

const A = 'dQw4w9WgXcQ';
const B = 'o1sUaVJUeB0';

const load = async () => {
  vi.resetModules();
  return import('./youtubeLinks');
};

beforeEach(() => {
  window.localStorage.clear();
});

describe('useYouTubeLinksStore', () => {
  it('adds newest first, moves a re-pasted link to the top and persists', async () => {
    const { useYouTubeLinksStore, YOUTUBE_LINKS_STORAGE_KEY } = await load();
    const store = useYouTubeLinksStore.getState();

    expect(store.addSongs([buildYouTubeLinkSong(A, { title: 'A', author: 'x' }, 'music')])).toBe(1);
    expect(useYouTubeLinksStore.getState().addSongs([buildYouTubeLinkSong(B, { title: 'B', author: 'y' }, 'music')])).toBe(1);
    expect(useYouTubeLinksStore.getState().addSongs([buildYouTubeLinkSong(A, { title: 'A2', author: 'x' }, 'video')])).toBe(0);

    const songs = useYouTubeLinksStore.getState().songs;
    expect(songs.map(song => song.id)).toEqual([A, B]);
    expect(songs[0]).toMatchObject({ title: 'A2', youtubeVideoKind: 'video' });
    expect(JSON.parse(window.localStorage.getItem(YOUTUBE_LINKS_STORAGE_KEY) || '[]')).toHaveLength(2);
  });

  it('restores the list on the next visit and drops corrupt entries', async () => {
    window.localStorage.setItem('echora.youtube-links', JSON.stringify([
      buildYouTubeLinkSong(A, { title: 'A', author: 'x', thumbnailUrl: 'https://evil.test/x.png' }, 'music'),
      { id: '../../etc', title: 'bad' },
      { id: B },
      'nonsense',
    ]));
    const { useYouTubeLinksStore } = await load();
    const songs = useYouTubeLinksStore.getState().songs;
    expect(songs).toHaveLength(1);
    expect(songs[0]).toMatchObject({ id: A, source: 'ytmusic', audioUrl: A });
    // A cover from anywhere but YouTube's image host is not trusted.
    expect(songs[0].coverUrl).toBe(`https://i.ytimg.com/vi/${A}/hqdefault.jpg`);
  });

  it('switches mode, removes and clears', async () => {
    const { useYouTubeLinksStore } = await load();
    useYouTubeLinksStore.getState().addSongs([
      buildYouTubeLinkSong(A, { title: 'A', author: 'x' }, 'music'),
      buildYouTubeLinkSong(B, { title: 'B', author: 'y' }, 'music'),
    ]);
    useYouTubeLinksStore.getState().setKind(B, 'video');
    expect(useYouTubeLinksStore.getState().songs.find(song => song.id === B)?.youtubeVideoKind).toBe('video');
    useYouTubeLinksStore.getState().removeSong(A);
    expect(useYouTubeLinksStore.getState().songs.map(song => song.id)).toEqual([B]);
    useYouTubeLinksStore.getState().clear();
    expect(useYouTubeLinksStore.getState().songs).toEqual([]);
    expect(window.localStorage.getItem('echora.youtube-links')).toBe('[]');
  });
});
