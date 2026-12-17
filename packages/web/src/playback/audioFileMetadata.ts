// src/playback/audioFileMetadata.ts
//
// Reads the little Echora needs from an uploaded audio file - title, artist, album, cover art -
// without pulling a tag-parsing dependency into the bundle. Two containers carry almost every
// tagged file a listener owns:
//
//   - ID3v2 (MP3, and some AAC/WAV files): v2.2, v2.3 and v2.4 text frames plus the picture frame.
//   - FLAC metadata blocks: Vorbis comments plus the PICTURE block (also how Ogg-free FLAC rips
//     carry their tags).
//
// Everything else (MP4/M4A atoms, Ogg pages, RIFF INFO) falls back to the file name, which is
// usually "Artist - Title" or "01. Title" anyway. Missing or broken tags are never an error: the
// worst outcome is a song titled after its file.

export interface AudioFileTags {
  title?: string;
  artist?: string;
  album?: string;
  picture?: { mimeType: string; data: Uint8Array };
}

export interface AudioFileMetadata {
  title: string;
  artist: string;
  album?: string;
  picture?: { mimeType: string; data: Uint8Array };
}

/** Audio containers the browser's <audio> element can usually decode. */
export const AUDIO_FILE_EXTENSIONS = ['mp3', 'm4a', 'mp4', 'aac', 'wav', 'flac', 'ogg', 'oga', 'opus', 'webm', 'weba'] as const;

/** Lyric formats `parseUploadedLyrics` understands (via core's `detectFormat`). */
export const LYRIC_FILE_EXTENSIONS = ['lrc', 'ttml', 'vtt', 'yrc', 'qrc', 'krc'] as const;

export const fileExtension = (name: string): string => {
  const match = /\.([^./\\]+)$/.exec(name);
  return match ? match[1].toLowerCase() : '';
};

export const fileBaseName = (name: string): string => name.replace(/\.[^./\\]+$/, '');

export const isAudioFile = (file: { name: string; type?: string }): boolean => (
  (typeof file.type === 'string' && file.type.startsWith('audio/'))
  || (AUDIO_FILE_EXTENSIONS as readonly string[]).includes(fileExtension(file.name))
);

export const isLyricFile = (file: { name: string }): boolean => (
  (LYRIC_FILE_EXTENSIONS as readonly string[]).includes(fileExtension(file.name))
);

/** Human-readable format lists for upload copy — derived from the constants above so the
 *  UI text can never drift from what the picker actually accepts. */
export const UPLOAD_FORMAT_LABEL = AUDIO_FILE_EXTENSIONS.map(ext => ext.toUpperCase()).join(', ');
export const UPLOAD_LYRIC_FORMAT_LABEL = LYRIC_FILE_EXTENSIONS.map(ext => `.${ext}`).join(' / ');

/** The `accept` attribute for the upload input: audio plus the lyric files that can travel with it. */
export const UPLOAD_ACCEPT = [
  'audio/*',
  ...AUDIO_FILE_EXTENSIONS.map(ext => `.${ext}`),
  ...LYRIC_FILE_EXTENSIONS.map(ext => `.${ext}`),
].join(',');

/**
 * "01. Artist - Title.mp3" → { artist, title }. Only a spaced dash splits, so titles such as
 * "Re-Born" or "ラブ・ストーリーは突然に" survive intact.
 */
export const parseFileNameMetadata = (fileName: string): { title: string; artist?: string } => {
  let base = fileBaseName(fileName).replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  // Leading track numbers: "01 ", "01. ", "1 - ", "(03) ".
  base = base.replace(/^\(?\d{1,3}\)?(?:\s*[.\-–—]\s*|\s+)(?=\S)/u, '').trim();
  const parts = base.split(/\s+[-–—]\s+/u).map(part => part.trim()).filter(Boolean);
  if (parts.length >= 2) {
    return { artist: parts[0], title: parts.slice(1).join(' - ') };
  }
  return { title: base || fileBaseName(fileName) || fileName };
};

// ---------------------------------------------------------------------------------------------
// Text decoding

const decodeWith = (label: string, bytes: Uint8Array, fatal = false): string | null => {
  try {
    return new TextDecoder(label, { fatal }).decode(bytes);
  } catch {
    return null;
  }
};

const decodeLatin1 = (bytes: Uint8Array): string => {
  let out = '';
  for (let index = 0; index < bytes.length; index += 1) out += String.fromCharCode(bytes[index]);
  return out;
};

/**
 * ID3 encoding 0 is nominally ISO-8859-1, but plenty of taggers wrote UTF-8 (or a local code page)
 * into it. Valid UTF-8 is overwhelmingly likely to be what was meant; anything else stays Latin-1.
 */
const decodeLegacyText = (bytes: Uint8Array): string => {
  if (bytes.every(byte => byte < 0x80)) return decodeLatin1(bytes);
  return decodeWith('utf-8', bytes, true) ?? decodeLatin1(bytes);
};

const decodeUtf16 = (bytes: Uint8Array, defaultEndian: 'le' | 'be'): string => {
  let endian = defaultEndian;
  let start = 0;
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) { endian = 'le'; start = 2; }
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) { endian = 'be'; start = 2; }
  }
  return decodeWith(endian === 'le' ? 'utf-16le' : 'utf-16be', bytes.subarray(start)) ?? '';
};

const decodeId3Text = (encoding: number, bytes: Uint8Array): string => {
  if (encoding === 1) return decodeUtf16(bytes, 'le');
  if (encoding === 2) return decodeUtf16(bytes, 'be');
  if (encoding === 3) return decodeWith('utf-8', bytes) ?? '';
  return decodeLegacyText(bytes);
};

/** v2.4 allows several values separated by NUL; the first one is the display value. */
const cleanTagText = (text: string): string | undefined => {
  const first = text.split('\u0000').map(part => part.trim()).find(Boolean);
  return first || undefined;
};

/** Offset just past a NUL terminator for the given encoding (two-byte NUL for UTF-16). */
const skipTerminatedString = (bytes: Uint8Array, start: number, encoding: number): number => {
  if (encoding === 1 || encoding === 2) {
    for (let index = start; index + 1 < bytes.length; index += 2) {
      if (bytes[index] === 0 && bytes[index + 1] === 0) return index + 2;
    }
    return bytes.length;
  }
  for (let index = start; index < bytes.length; index += 1) {
    if (bytes[index] === 0) return index + 1;
  }
  return bytes.length;
};

// ---------------------------------------------------------------------------------------------
// ID3v2

const syncSafe = (bytes: Uint8Array, offset: number): number => (
  ((bytes[offset] & 0x7f) << 21) | ((bytes[offset + 1] & 0x7f) << 14) | ((bytes[offset + 2] & 0x7f) << 7) | (bytes[offset + 3] & 0x7f)
);

const uint32 = (bytes: Uint8Array, offset: number): number => (
  ((bytes[offset] << 24) >>> 0) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3]
);

/** Reverses ID3 unsynchronisation: every `FF 00` pair loses its `00`. */
const removeUnsync = (bytes: Uint8Array): Uint8Array => {
  const out = new Uint8Array(bytes.length);
  let length = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    out[length++] = bytes[index];
    if (bytes[index] === 0xff && bytes[index + 1] === 0x00) index += 1;
  }
  return out.subarray(0, length);
};

const imageMimeFromId3 = (raw: string): string => {
  const value = raw.trim().toLowerCase();
  if (value === 'png' || value === 'image/png') return 'image/png';
  if (value === 'jpg' || value === 'jpeg' || value === 'image/jpg' || value === 'image/jpeg') return 'image/jpeg';
  if (value.startsWith('image/')) return value;
  return 'image/jpeg';
};

/** Size of the ID3v2 tag at the start of `header` (10 bytes), or 0 when there is none. */
export const id3TagSize = (header: Uint8Array): number => {
  if (header.length < 10 || header[0] !== 0x49 || header[1] !== 0x44 || header[2] !== 0x33) return 0;
  const footer = (header[5] & 0x10) !== 0 ? 10 : 0;
  return 10 + syncSafe(header, 6) + footer;
};

export const parseId3v2 = (input: Uint8Array): AudioFileTags | null => {
  if (input.length < 10 || input[0] !== 0x49 || input[1] !== 0x44 || input[2] !== 0x33) return null;
  const version = input[3];
  if (version < 2 || version > 4) return null;
  const flags = input[5];
  const tagSize = syncSafe(input, 6);
  let body = input.subarray(10, Math.min(input.length, 10 + tagSize));
  // v2.2/v2.3 unsynchronise the whole tag; v2.4 does it per frame (handled below).
  if ((flags & 0x80) !== 0 && version < 4) body = removeUnsync(body);

  let offset = 0;
  if ((flags & 0x40) !== 0 && version >= 3) {
    // Extended header: v2.3 counts its size without the 4 size bytes, v2.4 includes them.
    const extendedSize = version === 4 ? syncSafe(body, 0) : uint32(body, 0) + 4;
    offset = extendedSize;
  }

  const tags: AudioFileTags = {};
  const idLength = version === 2 ? 3 : 4;
  const headerLength = version === 2 ? 6 : 10;

  while (offset + headerLength <= body.length) {
    const id = decodeLatin1(body.subarray(offset, offset + idLength));
    if (!/^[A-Z0-9]+$/.test(id)) break; // padding
    const size = version === 2
      ? (body[offset + 3] << 16) | (body[offset + 4] << 8) | body[offset + 5]
      : version === 4 ? syncSafe(body, offset + 4) : uint32(body, offset + 4);
    const frameFlags = version === 2 ? 0 : body[offset + 9];
    const start = offset + headerLength;
    const end = start + size;
    if (size <= 0 || end > body.length) break;
    let frame = body.subarray(start, end);
    offset = end;

    if (version === 4) {
      // Compressed/encrypted frames are skipped; a data-length indicator prefixes 4 bytes.
      if ((frameFlags & 0x0c) !== 0) continue;
      if ((frameFlags & 0x01) !== 0) frame = frame.subarray(4);
      if ((frameFlags & 0x02) !== 0) frame = removeUnsync(frame);
    } else if (version === 3 && (frameFlags & 0xc0) !== 0) {
      continue;
    }
    if (!frame.length) continue;

    const key = id === 'TT2' || id === 'TIT2' ? 'title'
      : id === 'TP1' || id === 'TPE1' ? 'artist'
        : id === 'TP2' || id === 'TPE2' ? 'albumArtist'
          : id === 'TAL' || id === 'TALB' ? 'album'
            : id === 'PIC' || id === 'APIC' ? 'picture'
              : null;
    if (!key) continue;

    if (key === 'picture') {
      if (tags.picture) continue;
      const encoding = frame[0];
      let cursor = 1;
      let mimeType: string;
      if (version === 2) {
        mimeType = imageMimeFromId3(decodeLatin1(frame.subarray(1, 4)));
        cursor = 4;
      } else {
        const mimeEnd = skipTerminatedString(frame, 1, 0);
        mimeType = imageMimeFromId3(decodeLatin1(frame.subarray(1, Math.max(1, mimeEnd - 1))));
        cursor = mimeEnd;
      }
      cursor += 1; // picture type
      cursor = skipTerminatedString(frame, cursor, encoding);
      const data = frame.subarray(cursor);
      if (data.length > 16) tags.picture = { mimeType, data: data.slice() };
      continue;
    }

    const text = cleanTagText(decodeId3Text(frame[0], frame.subarray(1)));
    if (!text) continue;
    if (key === 'albumArtist') {
      if (!tags.artist) tags.artist = text;
      continue;
    }
    // TPE1 beats a TPE2 fallback that happened to come first.
    if (key === 'artist' || !tags[key]) tags[key] = text;
  }

  return tags;
};

// ---------------------------------------------------------------------------------------------
// FLAC

const uint32le = (bytes: Uint8Array, offset: number): number => (
  bytes[offset] + (bytes[offset + 1] << 8) + (bytes[offset + 2] << 16) + ((bytes[offset + 3] << 24) >>> 0)
);

export const parseFlacMetadata = (input: Uint8Array): AudioFileTags | null => {
  if (input.length < 8 || decodeLatin1(input.subarray(0, 4)) !== 'fLaC') return null;
  const tags: AudioFileTags = {};
  let offset = 4;
  let last = false;
  while (!last && offset + 4 <= input.length) {
    const header = input[offset];
    last = (header & 0x80) !== 0;
    const type = header & 0x7f;
    const length = (input[offset + 1] << 16) | (input[offset + 2] << 8) | input[offset + 3];
    const start = offset + 4;
    const end = start + length;
    offset = end;
    if (end > input.length) break;
    const block = input.subarray(start, end);

    if (type === 4) {
      // VORBIS_COMMENT: little-endian vendor string, then `count` "KEY=value" entries.
      let cursor = 0;
      const vendorLength = uint32le(block, cursor);
      cursor += 4 + vendorLength;
      const count = uint32le(block, cursor);
      cursor += 4;
      for (let index = 0; index < count && cursor + 4 <= block.length; index += 1) {
        const entryLength = uint32le(block, cursor);
        cursor += 4;
        const entry = decodeWith('utf-8', block.subarray(cursor, cursor + entryLength)) ?? '';
        cursor += entryLength;
        const separator = entry.indexOf('=');
        if (separator <= 0) continue;
        const field = entry.slice(0, separator).toUpperCase();
        const value = entry.slice(separator + 1).trim();
        if (!value) continue;
        if (field === 'TITLE' && !tags.title) tags.title = value;
        else if (field === 'ARTIST' && !tags.artist) tags.artist = value;
        else if (field === 'ALBUMARTIST' && !tags.artist) tags.artist = value;
        else if (field === 'ALBUM' && !tags.album) tags.album = value;
      }
    } else if (type === 6 && !tags.picture) {
      // PICTURE: type, mime, description, dimensions, then the image bytes.
      let cursor = 4;
      const mimeLength = uint32(block, cursor);
      cursor += 4;
      const mimeType = imageMimeFromId3(decodeLatin1(block.subarray(cursor, cursor + mimeLength)));
      cursor += mimeLength;
      const descriptionLength = uint32(block, cursor);
      cursor += 4 + descriptionLength + 16;
      const dataLength = uint32(block, cursor);
      cursor += 4;
      const data = block.subarray(cursor, cursor + dataLength);
      if (data.length > 16) tags.picture = { mimeType, data: data.slice() };
    }
  }
  return tags;
};

// ---------------------------------------------------------------------------------------------
// File entry point

/** Tags beyond this size are almost certainly broken (or a huge embedded scan) - not worth reading. */
const MAX_TAG_BYTES = 12 * 1024 * 1024;
const FLAC_SCAN_BYTES = 4 * 1024 * 1024;

const readBytes = async (blob: Blob, start: number, end: number): Promise<Uint8Array> => {
  const slice = blob.slice(start, end);
  if (typeof slice.arrayBuffer === 'function') return new Uint8Array(await slice.arrayBuffer());
  // jsdom and very old Safari: FileReader is the only reader.
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file.'));
    reader.readAsArrayBuffer(slice);
  });
};

export const readAudioFileTags = async (file: Blob): Promise<AudioFileTags> => {
  try {
    const head = await readBytes(file, 0, Math.min(file.size, 10));
    const id3Size = id3TagSize(head);
    if (id3Size > 0) {
      const bytes = await readBytes(file, 0, Math.min(file.size, id3Size, MAX_TAG_BYTES));
      return parseId3v2(bytes) ?? {};
    }
    if (decodeLatin1(head.subarray(0, 4)) === 'fLaC') {
      const bytes = await readBytes(file, 0, Math.min(file.size, FLAC_SCAN_BYTES));
      return parseFlacMetadata(bytes) ?? {};
    }
  } catch {
    // Unreadable tags are never fatal: the file name still names the song.
  }
  return {};
};

export const readAudioFileMetadata = async (file: File): Promise<AudioFileMetadata> => {
  const tags = await readAudioFileTags(file);
  const fromName = parseFileNameMetadata(file.name);
  return {
    title: tags.title || fromName.title,
    artist: tags.artist || fromName.artist || '',
    album: tags.album,
    picture: tags.picture,
  };
};

/**
 * Duration from the browser's own decoder. Resolves `undefined` instead of rejecting: a file the
 * metadata probe cannot measure may still play, and its real length arrives on `loadedmetadata`.
 */
export const probeAudioDuration = (url: string, timeoutMs = 8000): Promise<number | undefined> => (
  new Promise(resolve => {
    if (typeof Audio === 'undefined') { resolve(undefined); return; }
    let settled = false;
    const audio = new Audio();
    const finish = (value: number | undefined) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      audio.removeAttribute('src');
      try { audio.load(); } catch { /* jsdom */ }
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(undefined), timeoutMs);
    audio.preload = 'metadata';
    audio.addEventListener('loadedmetadata', () => finish(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : undefined));
    audio.addEventListener('error', () => finish(undefined));
    audio.src = url;
  })
);
