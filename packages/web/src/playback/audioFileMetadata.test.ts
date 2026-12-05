import { describe, expect, it } from 'vitest';
import {
  id3TagSize,
  isAudioFile,
  isLyricFile,
  parseFileNameMetadata,
  parseFlacMetadata,
  parseId3v2,
  readAudioFileTags,
} from './audioFileMetadata';

const ascii = (text: string) => Array.from(text, char => char.charCodeAt(0));
const utf8 = (text: string) => Array.from(new TextEncoder().encode(text));
const utf16le = (text: string) => {
  const out: number[] = [0xff, 0xfe];
  for (const char of text) {
    const code = char.charCodeAt(0);
    out.push(code & 0xff, code >> 8);
  }
  return out;
};
const syncSafe = (size: number) => [(size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f];
const be32 = (size: number) => [(size >>> 24) & 0xff, (size >> 16) & 0xff, (size >> 8) & 0xff, size & 0xff];
const le32 = (size: number) => [size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >>> 24) & 0xff];

const id3Frame = (version: 3 | 4, id: string, body: number[]) => [
  ...ascii(id),
  ...(version === 4 ? syncSafe(body.length) : be32(body.length)),
  0, 0,
  ...body,
];

const id3Tag = (version: 3 | 4, frames: number[][]) => {
  const body = frames.flat();
  const padding = new Array(16).fill(0);
  return new Uint8Array([...ascii('ID3'), version, 0, 0, ...syncSafe(body.length + padding.length), ...body, ...padding]);
};

const FAKE_JPEG = [0xff, 0xd8, 0xff, 0xe0, ...new Array(40).fill(7)];

describe('parseFileNameMetadata', () => {
  it('splits "Artist - Title" and drops track numbers', () => {
    expect(parseFileNameMetadata('01. YOASOBI - 夜に駆ける.mp3')).toEqual({ artist: 'YOASOBI', title: '夜に駆ける' });
    expect(parseFileNameMetadata('03 - 告白氣球.flac')).toEqual({ title: '告白氣球' });
  });

  it('keeps hyphenated titles intact', () => {
    expect(parseFileNameMetadata('Re-Born.m4a')).toEqual({ title: 'Re-Born' });
  });

  it('falls back to the raw name when nothing is left', () => {
    expect(parseFileNameMetadata('track_name.wav')).toEqual({ title: 'track name' });
  });
});

describe('file classification', () => {
  it('recognises audio by MIME type or extension', () => {
    expect(isAudioFile({ name: 'a.bin', type: 'audio/mpeg' })).toBe(true);
    expect(isAudioFile({ name: 'song.FLAC', type: '' })).toBe(true);
    expect(isAudioFile({ name: 'cover.jpg', type: 'image/jpeg' })).toBe(false);
  });

  it('recognises lyric files', () => {
    expect(isLyricFile({ name: 'song.lrc' })).toBe(true);
    expect(isLyricFile({ name: 'song.TTML' })).toBe(true);
    expect(isLyricFile({ name: 'notes.txt' })).toBe(false);
  });
});

describe('parseId3v2', () => {
  it('reads v2.3 UTF-16 text frames and the attached picture', () => {
    const tag = id3Tag(3, [
      id3Frame(3, 'TIT2', [1, ...utf16le('晴天')]),
      id3Frame(3, 'TPE1', [0, ...ascii('Jay Chou')]),
      id3Frame(3, 'TALB', [1, ...utf16le('葉惠美')]),
      id3Frame(3, 'APIC', [0, ...ascii('image/jpeg'), 0, 3, 0, ...FAKE_JPEG]),
    ]);
    const tags = parseId3v2(tag);
    expect(tags?.title).toBe('晴天');
    expect(tags?.artist).toBe('Jay Chou');
    expect(tags?.album).toBe('葉惠美');
    expect(tags?.picture?.mimeType).toBe('image/jpeg');
    expect(Array.from(tags?.picture?.data ?? [])).toEqual(FAKE_JPEG);
  });

  it('reads v2.4 UTF-8 frames and prefers TPE1 over a TPE2 fallback', () => {
    const tag = id3Tag(4, [
      id3Frame(4, 'TPE2', [3, ...utf8('Various Artists')]),
      id3Frame(4, 'TIT2', [3, ...utf8('夜に駆ける')]),
      id3Frame(4, 'TPE1', [3, ...utf8('YOASOBI')]),
    ]);
    const tags = parseId3v2(tag);
    expect(tags).toMatchObject({ title: '夜に駆ける', artist: 'YOASOBI' });
  });

  it('decodes UTF-8 written into a Latin-1 frame', () => {
    const tag = id3Tag(3, [id3Frame(3, 'TIT2', [0, ...utf8('小幸運')])]);
    expect(parseId3v2(tag)?.title).toBe('小幸運');
  });

  it('reports the full tag size from the header', () => {
    const tag = id3Tag(3, [id3Frame(3, 'TIT2', [0, ...ascii('A')])]);
    expect(id3TagSize(tag.subarray(0, 10))).toBe(tag.length);
    expect(id3TagSize(new Uint8Array(10))).toBe(0);
  });

  it('returns null for data without an ID3 header', () => {
    expect(parseId3v2(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).toBeNull();
  });
});

describe('parseFlacMetadata', () => {
  const vorbis = (comments: string[]) => {
    const vendor = utf8('reference libFLAC');
    const entries = comments.flatMap(comment => {
      const bytes = utf8(comment);
      return [...le32(bytes.length), ...bytes];
    });
    return [...le32(vendor.length), ...vendor, ...le32(comments.length), ...entries];
  };
  const block = (type: number, body: number[], last: boolean) => [
    (last ? 0x80 : 0) | type,
    (body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff,
    ...body,
  ];

  it('reads Vorbis comments and the picture block', () => {
    const picture = [
      ...be32(3),
      ...be32(9), ...ascii('image/png'),
      ...be32(0),
      ...be32(1), ...be32(1), ...be32(24), ...be32(0),
      ...be32(FAKE_JPEG.length), ...FAKE_JPEG,
    ];
    const bytes = new Uint8Array([
      ...ascii('fLaC'),
      ...block(0, new Array(34).fill(0), false),
      ...block(4, vorbis(['title=Blue Knot', 'ARTIST=Yoshiyuki Tatsuya', 'ALBUM=Echora']), false),
      ...block(6, picture, true),
    ]);
    const tags = parseFlacMetadata(bytes);
    expect(tags).toMatchObject({ title: 'Blue Knot', artist: 'Yoshiyuki Tatsuya', album: 'Echora' });
    expect(tags?.picture?.mimeType).toBe('image/png');
  });
});

describe('readAudioFileTags', () => {
  it('reads an ID3 tag from the start of a blob', async () => {
    const tag = id3Tag(3, [id3Frame(3, 'TIT2', [0, ...ascii('From Blob')])]);
    const blob = new Blob([tag, new Uint8Array(512)]);
    await expect(readAudioFileTags(blob)).resolves.toMatchObject({ title: 'From Blob' });
  });

  it('returns no tags for an untagged file', async () => {
    await expect(readAudioFileTags(new Blob([new Uint8Array(64)]))).resolves.toEqual({});
  });
});
