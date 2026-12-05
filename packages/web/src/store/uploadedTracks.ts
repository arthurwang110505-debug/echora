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
// Blob URLs only live as long as the document, so persisted songs (recent list, playback snapshot)
// never trust a stored `audioUrl` for an upload: `playerStore` asks this module for a fresh one.

import { create } from 'zustand';
import type { Song } from '@echora/core';
import {
  fileBaseName,
  isAudioFile,
  isLyricFile,
  probeAudioDuration,
  readAudioFileMetadata,
} from '../playback/audioFileMetadata';
import { parseUploadedLyrics, removeUploadedLyrics, writeUploadedLyrics } from '../playback/lyricsImport';

const DB_NAME = 'echora-uploads';
const DB_VERSION = 1;
const STORE = 'tracks';

/** Larger files are almost certainly not songs (or will not fit comfortably in browser storage). */
export const MAX_UPLOAD_BYTES = 400 * 1024 * 1024;

export interface StoredUploadTrack {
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
  audio: Blob;
  cover?: Blob;
}

export type UploadedTrackInfo = Omit<StoredUploadTrack, 'audio' | 'cover'> & { hasCover: boolean };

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

type HydrationStatus = 'idle' | 'loading' | 'ready';

interface UploadedTracksState {
  songs: Song[];
  tracks: UploadedTrackInfo[];
  status: HydrationStatus;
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

// ---------------------------------------------------------------------------------------------
// IndexedDB

let databasePromise: Promise<IDBDatabase> | null = null;

const openDatabase = (): Promise<IDBDatabase> => {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this browser.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        databasePromise = null;
      };
      resolve(database);
    };
    request.onerror = () => reject(request.error ?? new Error('IndexedDB refused to open.'));
    request.onblocked = () => reject(new Error('Another tab is holding the upload store open.'));
  });
  databasePromise.catch(() => { databasePromise = null; });
  return databasePromise;
};

const runRequest = async <T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
  const database = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const transaction = database.transaction(STORE, mode);
    const request = run(transaction.objectStore(STORE));
    let result: T;
    request.onsuccess = () => { result = request.result; };
    request.onerror = () => reject(request.error ?? new Error('The upload store rejected the request.'));
    // Resolve on commit, not on request success: a quota failure surfaces as an abort.
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(transaction.error ?? new Error('The upload store transaction was aborted.'));
  });
};

// ---------------------------------------------------------------------------------------------
// Object URLs

const objectUrls = new Map<string, { audio: string; cover?: string }>();
/** Session-only tracks (IndexedDB write failed) keep their blobs here so they still play. */
const sessionTracks = new Map<string, StoredUploadTrack>();

const createUrl = (blob: Blob): string | undefined => {
  try {
    return typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : undefined;
  } catch {
    return undefined;
  }
};

const revokeUrls = (id: string) => {
  const urls = objectUrls.get(id);
  if (!urls) return;
  try {
    URL.revokeObjectURL(urls.audio);
    if (urls.cover) URL.revokeObjectURL(urls.cover);
  } catch {
    // Revocation is best effort.
  }
  objectUrls.delete(id);
};

const urlsFor = (track: StoredUploadTrack) => {
  const existing = objectUrls.get(track.id);
  if (existing) return existing;
  const urls = { audio: createUrl(track.audio) || '', cover: track.cover ? createUrl(track.cover) : undefined };
  objectUrls.set(track.id, urls);
  return urls;
};

// ---------------------------------------------------------------------------------------------
// Conversions

export const uploadedTrackToSong = (track: Pick<StoredUploadTrack, 'id' | 'title' | 'artist' | 'album' | 'durationMs'>, urls?: { audio?: string; cover?: string }): Song => ({
  id: track.id,
  title: track.title,
  artists: track.artist ? [{ id: `upload-artist:${track.artist}`, name: track.artist }] : [],
  album: track.album ? { id: `upload-album:${track.album}`, name: track.album } : undefined,
  durationMs: track.durationMs,
  coverUrl: urls?.cover,
  audioUrl: urls?.audio || undefined,
  source: 'upload',
});

const toInfo = ({ audio: _audio, cover, ...rest }: StoredUploadTrack): UploadedTrackInfo => ({ ...rest, hasCover: Boolean(cover) });

const signature = (track: { fileName: string; size: number; lastModified: number }) => `${track.fileName}|${track.size}|${track.lastModified}`;

const createId = () => {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
    : Math.random().toString(36).slice(2, 14);
  return `upload-${Date.now().toString(36)}-${random}`;
};

const readText = (file: Blob): Promise<string> => {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the lyrics file.'));
    reader.readAsText(file);
  });
};

const normalizeBase = (name: string) => fileBaseName(name).trim().toLocaleLowerCase();

/** Strips the stale blob URLs a persisted upload carries; `playerStore` refills them on demand. */
export const stripUploadUrls = (song: Song): Song => (
  song.source === 'upload' ? { ...song, audioUrl: undefined, coverUrl: undefined } : song
);

let requestedPersistence = false;
const requestPersistentStorage = () => {
  if (requestedPersistence) return;
  requestedPersistence = true;
  try {
    // Without this a browser may evict the uploads under storage pressure. It is a request, not a
    // guarantee, and some browsers only grant it to installed PWAs.
    void navigator.storage?.persist?.().catch(() => undefined);
  } catch {
    // Not supported.
  }
};

const sortTracks = (tracks: StoredUploadTrack[]) => [...tracks].sort((a, b) => a.addedAt - b.addedAt);

let hydratePromise: Promise<void> | null = null;

export const useUploadedTracksStore = create<UploadedTracksState>((set, get) => {
  /** Rebuilds `songs`/`tracks` from the full stored list. */
  const publish = (tracks: StoredUploadTrack[]) => {
    const sorted = sortTracks(tracks);
    set({
      songs: sorted.map(track => {
        const urls = urlsFor(track);
        return uploadedTrackToSong(track, urls);
      }),
      tracks: sorted.map(toInfo),
    });
  };

  const loadAll = async (): Promise<StoredUploadTrack[]> => {
    let stored: StoredUploadTrack[] = [];
    try {
      stored = await runRequest<StoredUploadTrack[]>('readonly', store => store.getAll() as IDBRequest<StoredUploadTrack[]>);
      set({ persistent: true });
    } catch {
      set({ persistent: false });
    }
    const valid = stored.filter(track => track && typeof track.id === 'string' && track.audio instanceof Blob);
    return [...valid, ...sessionTracks.values()];
  };

  return {
    songs: [],
    tracks: [],
    status: 'idle',
    persistent: true,
    importing: false,
    lyricsRevision: 0,
    lyricsUpdatedIds: [],

    hydrate: () => {
      if (hydratePromise) return hydratePromise;
      set({ status: 'loading' });
      hydratePromise = loadAll().then(tracks => {
        publish(tracks);
        set({ status: 'ready' });
      });
      return hydratePromise;
    },

    addFiles: async (input) => {
      const files = Array.from(input as ArrayLike<File>);
      const result: UploadImportResult = {
        added: 0, duplicates: 0, unsupported: [], tooLarge: [], failed: [], lyricsMatched: 0, lyricsUnmatched: [], sessionOnly: 0,
      };
      if (!files.length) return result;
      await get().hydrate();
      set({ importing: true });
      requestPersistentStorage();

      const audioFiles: File[] = [];
      const lyricFiles: File[] = [];
      for (const file of files) {
        if (isLyricFile(file)) lyricFiles.push(file);
        else if (isAudioFile(file)) audioFiles.push(file);
        else result.unsupported.push(file.name);
      }

      const existing = await loadAll();
      const knownSignatures = new Set(existing.map(signature));
      const addedTracks: StoredUploadTrack[] = [];
      const baseTime = Date.now();

      for (const [index, file] of audioFiles.entries()) {
        if (file.size > MAX_UPLOAD_BYTES) { result.tooLarge.push(file.name); continue; }
        const lastModified = Number.isFinite(file.lastModified) ? file.lastModified : 0;
        const sig = signature({ fileName: file.name, size: file.size, lastModified });
        if (knownSignatures.has(sig)) { result.duplicates += 1; continue; }
        knownSignatures.add(sig);
        try {
          const metadata = await readAudioFileMetadata(file);
          const track: StoredUploadTrack = {
            id: createId(),
            title: metadata.title,
            artist: metadata.artist,
            album: metadata.album,
            fileName: file.name,
            mimeType: file.type || '',
            size: file.size,
            lastModified,
            // Keep the picked order stable even when several files land in the same millisecond.
            addedAt: baseTime + index,
            audio: file,
            cover: metadata.picture
              ? new Blob([metadata.picture.data as BlobPart], { type: metadata.picture.mimeType })
              : undefined,
          };
          const urls = urlsFor(track);
          const seconds = urls.audio ? await probeAudioDuration(urls.audio) : undefined;
          if (seconds) track.durationMs = Math.round(seconds * 1000);
          try {
            await runRequest('readwrite', store => store.put(track));
          } catch {
            sessionTracks.set(track.id, track);
            result.sessionOnly += 1;
          }
          addedTracks.push(track);
          result.added += 1;
        } catch {
          result.failed.push(file.name);
        }
      }

      // Lyrics travel by file name: "Song.mp3" + "Song.lrc". A lone audio file uploaded with a lone
      // lyrics file is paired regardless of names - that is unambiguous.
      const allTracks = [...existing, ...addedTracks];
      const lyricsUpdatedIds: string[] = [];
      for (const lyricFile of lyricFiles) {
        const base = normalizeBase(lyricFile.name);
        const target = [...addedTracks, ...existing].find(track => normalizeBase(track.fileName) === base)
          || (lyricFiles.length === 1 && addedTracks.length === 1 ? addedTracks[0] : undefined);
        if (!target) { result.lyricsUnmatched.push(lyricFile.name); continue; }
        try {
          const parsed = parseUploadedLyrics(await readText(lyricFile), target.title, target.artist);
          if (!parsed?.lines.length) { result.lyricsUnmatched.push(lyricFile.name); continue; }
          writeUploadedLyrics({ source: 'upload', id: target.id }, parsed);
          lyricsUpdatedIds.push(target.id);
          result.lyricsMatched += 1;
        } catch {
          result.lyricsUnmatched.push(lyricFile.name);
        }
      }

      publish(allTracks);
      set(state => ({
        importing: false,
        ...(lyricsUpdatedIds.length ? { lyricsRevision: state.lyricsRevision + 1, lyricsUpdatedIds } : {}),
      }));
      return result;
    },

    removeTrack: async (id) => {
      sessionTracks.delete(id);
      try {
        await runRequest('readwrite', store => store.delete(id));
      } catch {
        // A track that never reached IndexedDB has nothing to delete there.
      }
      removeUploadedLyrics({ source: 'upload', id });
      revokeUrls(id);
      set(state => ({
        songs: state.songs.filter(song => song.id !== id),
        tracks: state.tracks.filter(track => track.id !== id),
      }));
    },

    clearTracks: async () => {
      const ids = get().tracks.map(track => track.id);
      sessionTracks.clear();
      try {
        await runRequest('readwrite', store => store.clear());
      } catch {
        // Nothing persisted.
      }
      for (const id of ids) {
        removeUploadedLyrics({ source: 'upload', id });
        revokeUrls(id);
      }
      set({ songs: [], tracks: [] });
    },
  };
});

/** The live song (with working blob URLs) for an upload id, if it is loaded. */
export const getUploadedSong = (id: string): Song | undefined => (
  useUploadedTracksStore.getState().songs.find(song => song.id === id)
);

/** Waits for the library to load, then returns the playable song - or null if it was deleted. */
export const resolveUploadedSong = async (id: string): Promise<Song | null> => {
  await useUploadedTracksStore.getState().hydrate();
  return getUploadedSong(id) || null;
};

/** Test hook: forget the module-level caches so each test starts from an empty browser. */
export const resetUploadedTracksForTests = () => {
  for (const id of [...objectUrls.keys()]) revokeUrls(id);
  sessionTracks.clear();
  hydratePromise = null;
  databasePromise = null;
  requestedPersistence = false;
  useUploadedTracksStore.setState({ songs: [], tracks: [], status: 'idle', persistent: true, importing: false, lyricsRevision: 0, lyricsUpdatedIds: [] });
};
