import { create } from 'zustand';
import type { Song } from '@echora/core';

// src/store/youtubeLinks.ts
// The songs added through the 「YouTube 連結」 source. Kept in this browser (localStorage): they are
// only video ids plus a title, nothing private, and the list is what makes the source a place to
// come back to instead of a one-shot input.

export const YOUTUBE_LINKS_STORAGE_KEY = 'echora.youtube-links';
export const MAX_SAVED_YOUTUBE_LINKS = 100;

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** Only what is needed to play and match lyrics; a corrupt or foreign entry is dropped. */
const sanitize = (value: unknown): Song | null => {
  if (!value || typeof value !== 'object') return null;
  const song = value as Partial<Song>;
  if (typeof song.id !== 'string' || !VIDEO_ID.test(song.id)) return null;
  if (typeof song.title !== 'string' || !song.title.trim()) return null;
  const artist = Array.isArray(song.artists) ? song.artists[0] : null;
  const artistName = artist && typeof artist === 'object' && typeof artist.name === 'string' ? artist.name : 'YouTube';
  return {
    id: song.id,
    title: song.title,
    artists: [{ id: 'youtube-link', name: artistName }],
    coverUrl: typeof song.coverUrl === 'string' && /^https:\/\/i\d*\.ytimg\.com\//.test(song.coverUrl)
      ? song.coverUrl
      : `https://i.ytimg.com/vi/${song.id}/hqdefault.jpg`,
    source: 'ytmusic',
    audioUrl: song.id,
    youtubeVideoKind: song.youtubeVideoKind === 'video' ? 'video' : 'music',
    ...(typeof song.durationMs === 'number' && Number.isFinite(song.durationMs) ? { durationMs: song.durationMs } : {}),
  };
};

export const readSavedYouTubeLinks = (): Song[] => {
  if (typeof window === 'undefined') return [];
  try {
    const stored = JSON.parse(window.localStorage.getItem(YOUTUBE_LINKS_STORAGE_KEY) || '[]');
    if (!Array.isArray(stored)) return [];
    return stored.map(sanitize).filter((song): song is Song => Boolean(song)).slice(0, MAX_SAVED_YOUTUBE_LINKS);
  } catch {
    return [];
  }
};

const persist = (songs: Song[]) => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(YOUTUBE_LINKS_STORAGE_KEY, JSON.stringify(songs));
  } catch {
    // Storage full or blocked (private mode): the list still works for this visit.
  }
};

interface YouTubeLinksState {
  songs: Song[];
  /**
   * Adds songs at the top, newest first. A link pasted again moves to the top and takes the new
   * metadata and mode. Returns how many were not already in the list.
   */
  addSongs: (songs: Song[]) => number;
  removeSong: (id: string) => void;
  /** Switches one link between the lyric stage and plain video playback. */
  setKind: (id: string, kind: 'music' | 'video') => void;
  clear: () => void;
}

export const useYouTubeLinksStore = create<YouTubeLinksState>((set, get) => ({
  songs: readSavedYouTubeLinks(),

  addSongs: (incoming) => {
    const valid = incoming.map(sanitize).filter((song): song is Song => Boolean(song));
    if (!valid.length) return 0;
    const existing = get().songs;
    const incomingIds = new Set(valid.map(song => song.id));
    const added = valid.filter(song => !existing.some(item => item.id === song.id)).length;
    const next = [...valid, ...existing.filter(song => !incomingIds.has(song.id))].slice(0, MAX_SAVED_YOUTUBE_LINKS);
    persist(next);
    set({ songs: next });
    return added;
  },

  removeSong: (id) => {
    const next = get().songs.filter(song => song.id !== id);
    persist(next);
    set({ songs: next });
  },

  setKind: (id, kind) => {
    const next = get().songs.map(song => (song.id === id ? { ...song, youtubeVideoKind: kind } : song));
    persist(next);
    set({ songs: next });
  },

  clear: () => {
    persist([]);
    set({ songs: [] });
  },
}));
