import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readUploadedLyrics } from '../playback/lyricsImport';
import { resolveUploadedSong, stripUploadUrls, useUploadedTracksStore } from './uploadedTracks';
import { resetUploadedTracksForTests } from './uploadedTracksEngine';

// The test environment has no IndexedDB, which is exactly the private-mode path: uploads must still
// import and play for the session, and say that they will not persist.

const memoryStorage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
};

const audioFile = (name: string, size = 2048, lastModified = 1_700_000_000_000) => (
  new File([new Uint8Array(size)], name, { type: 'audio/mpeg', lastModified })
);

beforeEach(() => {
  vi.stubGlobal('window', {
    localStorage: memoryStorage(),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  });
  resetUploadedTracksForTests();
});

afterEach(() => {
  resetUploadedTracksForTests();
  vi.unstubAllGlobals();
});

describe('uploaded tracks', () => {
  it('turns picked audio files into playable upload songs', async () => {
    const result = await useUploadedTracksStore.getState().addFiles([audioFile('01. Aimer - 残響散歌.mp3')]);

    expect(result.added).toBe(1);
    const [song] = useUploadedTracksStore.getState().songs;
    expect(song).toMatchObject({ source: 'upload', title: '残響散歌', artists: [{ name: 'Aimer' }] });
    expect(song.audioUrl).toMatch(/^blob:/);
    expect(useUploadedTracksStore.getState().persistent).toBe(false);
    expect(result.sessionOnly).toBe(1);
  });

  it('attaches a lyrics file with the same name', async () => {
    const lrc = new File(['[00:01.00]第一行\n[00:04.00]第二行'], '01. Aimer - 残響散歌.lrc', { type: 'text/plain' });
    const result = await useUploadedTracksStore.getState().addFiles([audioFile('01. Aimer - 残響散歌.mp3'), lrc]);

    expect(result.lyricsMatched).toBe(1);
    const [song] = useUploadedTracksStore.getState().songs;
    expect(readUploadedLyrics(song)?.lines.map(line => line.fullText)).toEqual(['第一行', '第二行']);
  });

  it('pairs lyrics uploaded later with an existing track by file name', async () => {
    await useUploadedTracksStore.getState().addFiles([audioFile('Song A.mp3'), audioFile('Song B.mp3', 4096)]);
    const result = await useUploadedTracksStore.getState().addFiles([new File(['[00:02.00]B 的歌詞'], 'song b.lrc')]);

    expect(result.lyricsMatched).toBe(1);
    const songB = useUploadedTracksStore.getState().songs.find(song => song.title === 'Song B');
    expect(songB && readUploadedLyrics(songB)?.lines[0]?.fullText).toBe('B 的歌詞');
    expect(useUploadedTracksStore.getState().lyricsUpdatedIds).toEqual([songB?.id]);
  });

  it('skips duplicates and reports files it cannot use', async () => {
    await useUploadedTracksStore.getState().addFiles([audioFile('Same.mp3')]);
    const result = await useUploadedTracksStore.getState().addFiles([
      audioFile('Same.mp3'),
      new File(['x'], 'cover.jpg', { type: 'image/jpeg' }),
      new File(['[00:01.00]x'], 'nobody.lrc'),
    ]);

    expect(result).toMatchObject({ added: 0, duplicates: 1, unsupported: ['cover.jpg'], lyricsUnmatched: ['nobody.lrc'] });
    expect(useUploadedTracksStore.getState().songs).toHaveLength(1);
  });

  it('removes a track and its lyrics', async () => {
    const lrc = new File(['[00:01.00]x'], 'Gone.lrc');
    await useUploadedTracksStore.getState().addFiles([audioFile('Gone.mp3'), lrc]);
    const [song] = useUploadedTracksStore.getState().songs;

    await useUploadedTracksStore.getState().removeTrack(song.id);

    expect(useUploadedTracksStore.getState().songs).toEqual([]);
    expect(readUploadedLyrics(song)).toBeNull();
    await expect(resolveUploadedSong(song.id)).resolves.toBeNull();
  });

  it('strips dead blob URLs from persisted upload songs only', () => {
    expect(stripUploadUrls({ id: 'u', title: 't', artists: [], source: 'upload', audioUrl: 'blob:x', coverUrl: 'blob:y' }))
      .toMatchObject({ audioUrl: undefined, coverUrl: undefined });
    const demo = { id: 'd', title: 't', artists: [], source: 'local' as const, audioUrl: 'https://cdn/x.mp3' };
    expect(stripUploadUrls(demo)).toBe(demo);
  });
});
