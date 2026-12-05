import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Song } from '@echora/core';
import i18n from '../i18n';
import { usePlayerStore } from './playerStore';
import { stripUploadUrls, useUploadedTracksStore } from './uploadedTracks';
import { resetUploadedTracksForTests } from './uploadedTracksEngine';

const memoryStorage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
};

const audioFile = (name: string) => new File([new Uint8Array(1024)], name, { type: 'audio/mpeg', lastModified: 1 });

beforeEach(() => {
  vi.stubGlobal('window', {
    localStorage: memoryStorage(),
    dispatchEvent: vi.fn(),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  });
  // Lyrics lookups for uploads go to LRCLIB; the network is not part of these tests.
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  resetUploadedTracksForTests();
  usePlayerStore.setState({ currentSong: null, playlist: [], recentSongs: [], favoriteSongs: [], localError: null, activeSource: 'local' });
});

afterEach(() => {
  resetUploadedTracksForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('playing uploaded music', () => {
  it('plays a persisted upload from its live blob URL', async () => {
    await useUploadedTracksStore.getState().addFiles([audioFile('Mine.mp3')]);
    const live = useUploadedTracksStore.getState().songs[0];
    // What a reload leaves behind in the recent list: the same song, minus the dead blob URL.
    const persisted = stripUploadUrls({ ...live, audioUrl: 'blob:stale' });

    usePlayerStore.getState().play(persisted, [persisted]);

    const state = usePlayerStore.getState();
    expect(state.activeSource).toBe('upload');
    expect(state.currentSong?.audioUrl).toBe(live.audioUrl);
    expect(state.playlist[0]?.audioUrl).toBe(live.audioUrl);
    expect(state.localCommand).toMatchObject({ action: 'load', url: live.audioUrl, autoplay: true });
  });

  it('explains when an upload was removed from this browser', async () => {
    const ghost: Song = { id: 'upload-gone', title: 'Gone', artists: [], source: 'upload' };

    usePlayerStore.getState().play(ghost);
    await vi.waitFor(() => expect(usePlayerStore.getState().playbackState).toBe('error'));

    const state = usePlayerStore.getState();
    expect(state.localError).toBe(i18n.t('player.uploadMissing'));
  });

  it('gives a restored upload its URL back once the library loads', async () => {
    await useUploadedTracksStore.getState().addFiles([audioFile('Restored.mp3')]);
    const live = useUploadedTracksStore.getState().songs[0];
    usePlayerStore.setState({ currentSong: stripUploadUrls(live), recentSongs: [stripUploadUrls(live)] });

    // Any library change republishes the live songs (here: another upload).
    await useUploadedTracksStore.getState().addFiles([audioFile('Another.mp3')]);

    const state = usePlayerStore.getState();
    expect(state.currentSong?.audioUrl).toBe(live.audioUrl);
    expect(state.recentSongs[0]?.audioUrl).toBe(live.audioUrl);
  });

  it('routes pause and seek to the shared audio element', async () => {
    await useUploadedTracksStore.getState().addFiles([audioFile('Seek.mp3')]);
    usePlayerStore.getState().play(useUploadedTracksStore.getState().songs[0]);

    usePlayerStore.getState().seek(42);
    expect(usePlayerStore.getState().localCommand).toMatchObject({ action: 'seek', time: 42 });
    usePlayerStore.getState().pause();
    expect(usePlayerStore.getState().localCommand).toMatchObject({ action: 'pause' });
  });

  it('continues the queue from the picked track', async () => {
    await useUploadedTracksStore.getState().addFiles([audioFile('One.mp3'), audioFile('Two.mp3'), audioFile('Three.mp3')]);
    const songs = useUploadedTracksStore.getState().songs;

    usePlayerStore.getState().play(songs[1], songs);
    expect(usePlayerStore.getState().currentIndex).toBe(1);

    usePlayerStore.getState().next();
    expect(usePlayerStore.getState().currentSong?.title).toBe('Three');
  });
});

describe('picking lyrics from the LRCLIB search', () => {
  const song: Song = { id: 'sp-1', title: '晴天', artists: [{ id: 'a', name: '周杰倫' }], source: 'spotify', durationMs: 269000 };
  const record = {
    id: 9,
    name: '晴天',
    artistName: '周杰倫',
    duration: 269,
    instrumental: false,
    syncedLyrics: '[00:29.00] 故事的小黃花\n[00:33.00] 從出生那年就飄著',
  };

  it('shows the picked record and keeps it for the next time the song plays', async () => {
    usePlayerStore.setState({ currentSong: song, currentLyrics: null });

    expect(usePlayerStore.getState().applyLrcLibTrack(record)).toBe(true);
    expect(usePlayerStore.getState().currentLyrics).toMatchObject({ origin: 'lrclib', availability: 'available' });

    // Next play: no network needed, the pick comes back with its own origin.
    usePlayerStore.setState({ currentLyrics: null });
    await usePlayerStore.getState().fetchLyrics(song);
    expect(usePlayerStore.getState().currentLyrics?.lines[0]?.fullText).toBe('故事的小黃花');
    expect(usePlayerStore.getState().currentLyrics?.origin).toBe('lrclib');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses a record without timed lyrics', () => {
    usePlayerStore.setState({ currentSong: song, currentLyrics: null });
    expect(usePlayerStore.getState().applyLrcLibTrack({ ...record, syncedLyrics: undefined, plainLyrics: '故事的小黃花' })).toBe(false);
    expect(usePlayerStore.getState().currentLyrics).toBeNull();
  });

  it('forgets the pick when the listener asks for the automatic match again', async () => {
    usePlayerStore.setState({ currentSong: song, currentLyrics: null });
    usePlayerStore.getState().applyLrcLibTrack(record);

    await usePlayerStore.getState().rematchLyrics();

    // The network is offline in these tests, so the automatic match finds nothing - which proves
    // the stored pick was not simply served again.
    expect(fetch).toHaveBeenCalled();
    expect(usePlayerStore.getState().currentLyrics?.lines ?? []).toHaveLength(0);
  });

  it('leaves lyrics the listener imported alone on a re-match', async () => {
    usePlayerStore.setState({ currentSong: song, currentLyrics: null });
    usePlayerStore.getState().importLyricsText('[00:01.00] mine');

    await usePlayerStore.getState().rematchLyrics();

    expect(usePlayerStore.getState().currentLyrics).toMatchObject({ origin: 'upload' });
    expect(usePlayerStore.getState().currentLyrics?.lines[0]?.fullText).toBe('mine');
  });
});
