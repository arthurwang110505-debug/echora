/**
 * The music sources the app shell can switch between.
 *
 * - `ytmusic` / `spotify`: connected streaming accounts.
 * - `upload`: audio files the listener added from their own device (kept in this browser only).
 * - `link`: YouTube links the listener pasted (kept in this browser only). They play through the
 *   same IFrame player as `ytmusic` and their songs carry `source: 'ytmusic'`; `link` only names
 *   the place in the app they were picked from.
 * - `local`: the bundled royalty-free showcase catalogue.
 */
export type SourceId = 'spotify' | 'ytmusic' | 'link' | 'local' | 'upload';

/** Every value of `SourceId`, for validating a `?source=` parameter. */
export const SOURCE_IDS: readonly SourceId[] = ['spotify', 'ytmusic', 'link', 'local', 'upload'];

export const isSourceId = (value: string | null | undefined): value is SourceId => (
  SOURCE_IDS.includes(value as SourceId)
);

export function shouldResetSearchOnSourceChange(previousSource: SourceId, nextSource: SourceId): boolean {
  return previousSource !== nextSource;
}

/**
 * Sources whose audio is played by Echora's own `<audio>` element (as opposed to a provider's
 * embedded player). The showcase catalogue and the listener's uploads share that element, its
 * analyser routing and its transport controls.
 */
export const isFileAudioSource = (source: string | null | undefined): source is 'local' | 'upload' => (
  source === 'local' || source === 'upload'
);

/** Maps a song's source onto the shell's source switcher. */
export const sourceIdForSong = (source: string | null | undefined): SourceId => (
  source === 'spotify' || source === 'ytmusic' || source === 'upload' ? source : 'local'
);

/**
 * The switcher position after `song` starts playing.
 *
 * A pasted link is a `ytmusic` song, so `sourceIdForSong` alone would move the switcher from
 * 「YouTube 連結」 to 「YouTube Music」 the moment one starts - and coming back to the home page would
 * show the YouTube library instead of the links just pasted. While the link source is open, a
 * YouTube song keeps it open.
 */
export const sourceIdAfterPlay = (current: SourceId, songSource: string | null | undefined): SourceId => {
  const next = sourceIdForSong(songSource);
  return current === 'link' && next === 'ytmusic' ? 'link' : next;
};
