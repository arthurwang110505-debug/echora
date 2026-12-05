/**
 * The music sources the app shell can switch between.
 *
 * - `ytmusic` / `spotify`: connected streaming accounts.
 * - `upload`: audio files the listener added from their own device (kept in this browser only).
 * - `local`: the bundled royalty-free showcase catalogue.
 */
export type SourceId = 'spotify' | 'ytmusic' | 'local' | 'upload';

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
