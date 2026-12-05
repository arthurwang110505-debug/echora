// src/store/uploadedTracks.ts
//
// The listener's own uploaded music: audio files picked (or dropped) from their device, played by
// the same <audio> element as the showcase catalogue.
//
// "Upload" here means *into this browser*, not onto a server. Echora has no accounts and no file
// storage, and a music file is exactly the kind of thing that should not leave the device without
// a reason: the bytes go into IndexedDB, survive reloads and PWA restarts, and are played back from
// a `blob:` URL. That also keeps the stage's live spectrum working, since a blob URL is never
// CORS-tainted (see playback/audioRouting.ts).
//
// This module is the light half that the app shell (playerStore) needs: the state and a few
// lookups. IndexedDB, tag parsing and lyric pairing live in `uploadedTracksEngine.ts`, which is only
// fetched once a listener actually uses uploads - the shell has a hard size budget.
//
// Blob URLs only live as long as the document, so persisted songs (recent list, playback snapshot)
// never trust a stored `audioUrl` for an upload: `playerStore` asks this module for a fresh one.

import { create } from 'zustand';
import type { Song } from '@echora/core';

export interface UploadedTrackInfo {
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationMs?: number;
  fileName: string;
  mimeType: string;
  size: number;
  lastModified: number;
  addedAt: number;
  hasCover: boolean;
}

export interface UploadImportResult {
  added: number;
  duplicates: number;
  unsupported: string[];
  tooLarge: string[];
  failed: string[];
  lyricsMatched: number;
  lyricsUnmatched: string[];
  /** Tracks that could not be written to IndexedDB and only play until the tab is closed. */
  sessionOnly: number;
}

interface UploadedTracksState {
  songs: Song[];
  tracks: UploadedTrackInfo[];
  status: 'idle' | 'loading' | 'ready';
  /** False when IndexedDB is unavailable (private mode, blocked storage): uploads last one session. */
  persistent: boolean;
  importing: boolean;
  /** Bumped whenever lyrics are attached to an existing upload, so the player can reload them. */
  lyricsRevision: number;
  lyricsUpdatedIds: string[];
  hydrate: () => Promise<void>;
  addFiles: (files: Iterable<File> | ArrayLike<File>) => Promise<UploadImportResult>;
  removeTrack: (id: string) => Promise<void>;
  clearTracks: () => Promise<void>;
}

const engine = () => import('./uploadedTracksEngine');

export const useUploadedTracksStore = create<UploadedTracksState>(() => ({
  songs: [],
  tracks: [],
  status: 'idle',
  persistent: true,
  importing: false,
  lyricsRevision: 0,
  lyricsUpdatedIds: [],
  hydrate: () => engine().then(module => module.hydrate()),
  addFiles: files => engine().then(module => module.addFiles(files)),
  removeTrack: id => engine().then(module => module.removeTrack(id)),
  clearTracks: () => engine().then(module => module.clearTracks()),
}));

/** Strips the stale blob URLs a persisted upload carries; `playerStore` refills them on demand. */
export const stripUploadUrls = (song: Song): Song => (
  song.source === 'upload' ? { ...song, audioUrl: undefined, coverUrl: undefined } : song
);

/** The live song (with working blob URLs) for an upload id, if it is loaded. */
export const getUploadedSong = (id: string): Song | undefined => (
  useUploadedTracksStore.getState().songs.find(song => song.id === id)
);

/** Waits for the library to load, then returns the playable song - or null if it was deleted. */
export const resolveUploadedSong = async (id: string): Promise<Song | null> => {
  await useUploadedTracksStore.getState().hydrate();
  return getUploadedSong(id) || null;
};
