import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, FileAudio, Loader2, Play, Trash2, Upload } from 'lucide-react';
import type { Song } from '@echora/core';
import { UPLOAD_ACCEPT, UPLOAD_FORMAT_LABEL, UPLOAD_LYRIC_FORMAT_LABEL } from '../playback/audioFileMetadata';
import { useUploadedTracksStore, type UploadImportResult } from '../store/uploadedTracks';

// src/components/UploadMusicPanel.tsx
// The 「上傳音樂」 source: pick or drop audio files (and matching lyric files) from the device. The
// files stay in this browser - see store/uploadedTracks.ts for why nothing is sent to a server.

const formatDuration = (ms?: number) => {
  if (!ms || !Number.isFinite(ms)) return '';
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const SAMPLE_LRC = `[ti:Sample Song]
[ar:Echora]
[00:00.00]Your first lyric line
[00:04.00]A line appears here every few seconds
[00:08.00]Rename this file to match your audio file name
[00:12.00]Then choose both files together to upload
`;

const downloadSampleLrc = () => {
  const url = URL.createObjectURL(new Blob([SAMPLE_LRC], { type: 'text/plain;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'sample.lrc';
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const formatSize = (bytes: number) => {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
};

type Notice = { tone: 'ok' | 'warn' | 'error'; lines: string[] };

interface UploadMusicPanelProps {
  onPlay: (song: Song) => void;
  currentSongId?: string | null;
}

export default function UploadMusicPanel({ onPlay, currentSongId }: UploadMusicPanelProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const songs = useUploadedTracksStore(state => state.songs);
  const tracks = useUploadedTracksStore(state => state.tracks);
  const status = useUploadedTracksStore(state => state.status);
  const persistent = useUploadedTracksStore(state => state.persistent);
  const importing = useUploadedTracksStore(state => state.importing);
  const addFiles = useUploadedTracksStore(state => state.addFiles);
  const removeTrack = useUploadedTracksStore(state => state.removeTrack);
  const clearTracks = useUploadedTracksStore(state => state.clearTracks);
  const hydrate = useUploadedTracksStore(state => state.hydrate);
  const [dragActive, setDragActive] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => { void hydrate(); }, [hydrate]);

  const describeResult = useCallback((result: UploadImportResult): Notice => {
    const lines: string[] = [];
    if (result.added) lines.push(t('appHome.uploadAdded', { count: result.added }));
    if (result.lyricsMatched) lines.push(t('appHome.uploadLyricsMatched', { count: result.lyricsMatched }));
    else if (result.added) lines.push(t('appHome.uploadNoLyricsPureMusic'));
    if (result.duplicates) lines.push(t('appHome.uploadDuplicates', { count: result.duplicates }));
    if (result.sessionOnly) lines.push(t('appHome.uploadSessionOnly', { count: result.sessionOnly }));
    if (result.unsupported.length) lines.push(t('appHome.uploadUnsupported', { names: result.unsupported.join('、') }));
    if (result.tooLarge.length) lines.push(t('appHome.uploadTooLarge', { names: result.tooLarge.join('、') }));
    if (result.failed.length) lines.push(t('appHome.uploadFailed', { names: result.failed.join('、') }));
    if (result.lyricsUnmatched.length) lines.push(t('appHome.uploadLyricsUnmatched', { names: result.lyricsUnmatched.join('、') }));
    if (!lines.length) lines.push(t('appHome.uploadNothing'));
    const problems = result.unsupported.length + result.tooLarge.length + result.failed.length + result.lyricsUnmatched.length + result.sessionOnly;
    const tone: Notice['tone'] = result.added || result.lyricsMatched ? (problems ? 'warn' : 'ok') : 'error';
    return { tone, lines };
  }, [t]);

  const importFiles = useCallback(async (files: FileList | File[] | null) => {
    if (!files || !files.length) return;
    setNotice(null);
    const result = await addFiles(files);
    setNotice(describeResult(result));
  }, [addFiles, describeResult]);

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    void importFiles(event.dataTransfer?.files ?? null);
  };

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    if (!dragActive) setDragActive(true);
  };

  const songById = new Map(songs.map(song => [song.id, song]));

  return (
    <section aria-label={t('appHome.uploadPanelAria')} className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.04] p-4">
      <div
        role="group"
        aria-label={t('appHome.uploadDropAria')}
        onDragOver={onDragOver}
        onDragEnter={onDragOver}
        onDragLeave={() => setDragActive(false)}
        onDrop={onDrop}
        className={`flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-4 py-7 text-center transition sm:flex-row sm:text-left ${
          dragActive ? 'border-sky-300/70 bg-sky-400/10' : 'border-white/15 bg-black/10'
        }`}
      >
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-sky-400/15 text-sky-200">
          {importing ? <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin" /> : <Upload aria-hidden="true" className="h-5 w-5" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-white">{importing ? t('appHome.uploadImporting') : t('appHome.uploadTitle')}</p>
          <p className="mt-1 text-[11px] leading-5 text-slate-400">{t('appHome.uploadHint', { formats: UPLOAD_FORMAT_LABEL, lyricFormats: UPLOAD_LYRIC_FORMAT_LABEL })}</p>
          <p className="mt-0.5 text-[11px] leading-5 text-slate-500">{t('appHome.uploadPrivacy')}</p>
        </div>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={importing}
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl bg-sky-300 px-4 py-2 text-xs font-extrabold text-black transition hover:brightness-110 active:scale-95 disabled:cursor-wait disabled:opacity-60"
        >
          <FileAudio aria-hidden="true" className="h-4 w-4" />
          {t('appHome.uploadChoose')}
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={UPLOAD_ACCEPT}
          className="hidden"
          aria-label={t('appHome.uploadChoose')}
          data-testid="upload-music-input"
          onChange={event => {
            const files = event.target.files ? Array.from(event.target.files) : [];
            // Reset so picking the same file again still fires `change`.
            event.target.value = '';
            void importFiles(files);
          }}
        />
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <button
          type="button"
          onClick={downloadSampleLrc}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11px] font-bold text-slate-200 transition hover:bg-white/10 hover:text-white active:scale-95"
        >
          <Download aria-hidden="true" className="h-3.5 w-3.5" />
          {t('appHome.uploadSampleLrc')}
        </button>
        <p className="min-w-0 flex-1 text-[11px] leading-5 text-slate-500">{t('appHome.uploadSampleLrcHint')}</p>
      </div>

      {!persistent && status === 'ready' && (
        <p role="status" className="rounded-xl border border-amber-300/25 bg-amber-300/10 px-3 py-2 text-[11px] leading-5 text-amber-100">
          {t('appHome.uploadNotPersistent')}
        </p>
      )}

      {notice && (
        <div
          role="status"
          className={`rounded-xl border px-3 py-2 text-[11px] leading-5 ${
            notice.tone === 'ok' ? 'border-emerald-300/25 bg-emerald-300/10 text-[#9ff9d7]'
              : notice.tone === 'warn' ? 'border-amber-300/25 bg-amber-300/10 text-amber-100'
                : 'border-rose-300/25 bg-rose-300/10 text-rose-100'
          }`}
        >
          {notice.lines.map(line => <p key={line}>{line}</p>)}
        </div>
      )}

      {tracks.length > 0 && (
        <details className="group rounded-xl border border-white/10 bg-black/10">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-bold text-slate-300 transition hover:text-white">
            <span>{t('appHome.uploadManage', { count: tracks.length })}</span>
            <span aria-hidden="true" className="text-slate-500 transition group-open:rotate-180">▾</span>
          </summary>
          <ul className="max-h-72 space-y-1 overflow-y-auto px-2 pb-2">
            {tracks.map(track => {
              const song = songById.get(track.id);
              const isCurrent = currentSongId === track.id;
              return (
                <li key={track.id} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 ${isCurrent ? 'bg-sky-400/10' : 'hover:bg-white/[0.04]'}`}>
                  <button
                    type="button"
                    onClick={() => song && onPlay(song)}
                    disabled={!song}
                    aria-label={t('appHome.playAria', { title: track.title, artist: track.artist || t('appHome.unknownArtist') })}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/10 text-sky-200 transition hover:bg-sky-400/15 disabled:opacity-40"
                  >
                    <Play aria-hidden="true" className="h-3.5 w-3.5" fill="currentColor" />
                  </button>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-bold text-white">{track.title}</span>
                    <span className="block truncate text-[10px] text-slate-500">
                      {[track.artist || t('appHome.unknownArtist'), formatDuration(track.durationMs), formatSize(track.size)].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => void removeTrack(track.id)}
                    aria-label={t('appHome.uploadRemoveAria', { title: track.title })}
                    title={t('appHome.uploadRemove')}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-rose-400/10 hover:text-rose-200"
                  >
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex items-center justify-end gap-2 border-t border-white/[0.06] px-3 py-2">
            {confirmClear ? (
              <>
                <span className="text-[11px] text-rose-200">{t('appHome.uploadClearConfirm')}</span>
                <button type="button" onClick={() => setConfirmClear(false)} className="rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-slate-400 transition hover:bg-white/5 hover:text-white">{t('appHome.later')}</button>
                <button type="button" onClick={() => { setConfirmClear(false); setNotice(null); void clearTracks(); }} className="rounded-lg border border-rose-400/30 bg-rose-400/10 px-2.5 py-1.5 text-[11px] font-bold text-rose-200 transition hover:bg-rose-400/20">{t('appHome.uploadClearAll')}</button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirmClear(true)} className="rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-slate-500 transition hover:bg-rose-400/10 hover:text-rose-200">{t('appHome.uploadClearAll')}</button>
            )}
          </div>
        </details>
      )}
    </section>
  );
}
