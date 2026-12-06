import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Clapperboard, Link2, Loader2, Mic2, Play, Trash2 } from 'lucide-react';
import type { Song } from '@echora/core';
import { useYouTubeLinksStore } from '../store/youtubeLinks';
import {
  buildYouTubeLinkSong,
  lookupYouTubeLink,
  parseYouTubeLinks,
  MAX_LINKS_PER_PASTE,
  type YouTubeLinkLookup,
} from '../utils/youtubeLinks';

// src/components/YouTubeLinkPanel.tsx
// The 「YouTube 連結」 source: paste one or more links, pick how they play, and they are added to a
// list kept in this browser. See utils/youtubeLinks.ts for what is (and is not) needed to play one.

type Kind = 'music' | 'video';
type Notice = { tone: 'ok' | 'warn' | 'error'; lines: string[] };

interface YouTubeLinkPanelProps {
  /** Plays `song` with `queue` as the playlist. */
  onPlay: (song: Song, queue: Song[]) => void;
  currentSongId?: string | null;
  /** Injected in tests. */
  lookup?: (videoId: string) => Promise<YouTubeLinkLookup>;
}

export default function YouTubeLinkPanel({ onPlay, currentSongId, lookup = lookupYouTubeLink }: YouTubeLinkPanelProps) {
  const { t } = useTranslation();
  const songs = useYouTubeLinksStore(state => state.songs);
  const addSongs = useYouTubeLinksStore(state => state.addSongs);
  const removeSong = useYouTubeLinksStore(state => state.removeSong);
  const setKind = useYouTubeLinksStore(state => state.setKind);
  const clear = useYouTubeLinksStore(state => state.clear);
  const [draft, setDraft] = useState('');
  const [kind, setKindDraft] = useState<Kind>('music');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    const parsed = parseYouTubeLinks(draft);
    const problems: string[] = [];
    if (parsed.playlistOnly) problems.push(t('appHome.linkPlaylistUnsupported', { count: parsed.playlistOnly }));
    if (parsed.invalid.length) problems.push(t('appHome.linkInvalid', { items: parsed.invalid.slice(0, 3).join('、') }));
    if (parsed.truncated) problems.push(t('appHome.linkTruncated', { max: MAX_LINKS_PER_PASTE }));

    if (!parsed.videoIds.length) {
      setNotice({ tone: 'error', lines: problems.length ? problems : [t('appHome.linkEmpty')] });
      return;
    }

    setBusy(true);
    setNotice(null);
    try {
      const results = await Promise.all(parsed.videoIds.map(async id => ({ id, result: await lookup(id) })));
      const playable: Song[] = [];
      const rejected: string[] = [];
      let untitled = 0;
      for (const { id, result } of results) {
        if (result.ok) {
          playable.push(buildYouTubeLinkSong(id, result.metadata, kind));
        } else if (result.reason === 'unavailable') {
          // The lookup failed, not the video: keep it with a placeholder title so it still plays.
          untitled += 1;
          playable.push(buildYouTubeLinkSong(id, null, kind));
        } else {
          rejected.push(t(result.reason === 'not_embeddable' ? 'appHome.linkNotEmbeddable' : 'appHome.linkNotFound', { id }));
        }
      }

      const lines: string[] = [];
      if (playable.length) {
        const added = addSongs(playable);
        lines.push(t('appHome.linkAdded', { count: playable.length }));
        if (playable.length - added > 0) lines.push(t('appHome.linkAlreadySaved', { count: playable.length - added }));
      }
      if (untitled) lines.push(t('appHome.linkUntitled', { count: untitled }));
      lines.push(...rejected, ...problems);
      setNotice({
        tone: playable.length ? (rejected.length || problems.length || untitled ? 'warn' : 'ok') : 'error',
        lines,
      });

      if (playable.length) {
        setDraft('');
        // Read back from the store: it holds the merged list, newest first, which is the queue.
        const queue = useYouTubeLinksStore.getState().songs;
        const first = queue.find(song => song.id === playable[0].id) || playable[0];
        onPlay(first, queue);
      }
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter adds, Shift+Enter keeps a newline for pasting several links by hand. Not while an IME
    // is composing - Enter there confirms the candidate.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  };

  const kindButton = (value: Kind, label: string, Icon: typeof Mic2) => (
    <button
      type="button"
      onClick={() => setKindDraft(value)}
      aria-pressed={kind === value}
      className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-bold transition ${
        kind === value ? 'bg-white/[0.12] text-white' : 'text-slate-400 hover:text-white'
      }`}
    >
      <Icon aria-hidden="true" className="h-3.5 w-3.5" />
      {label}
    </button>
  );

  return (
    <section aria-label={t('appHome.linkPanelAria')} className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.04] p-4">
      <form onSubmit={event => void submit(event)} className="space-y-3">
        <label htmlFor="youtube-link-input" className="flex items-center gap-2 text-sm font-bold text-white">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-rose-400/15 text-rose-200">
            <Link2 aria-hidden="true" className="h-4 w-4" />
          </span>
          {t('appHome.linkTitle')}
        </label>
        <textarea
          id="youtube-link-input"
          value={draft}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          rows={2}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          placeholder={t('appHome.linkPlaceholder')}
          className="block w-full resize-y rounded-xl border border-white/10 bg-[#111720] px-3 py-2.5 font-mono text-xs leading-5 text-white outline-none placeholder:text-slate-600 focus:border-rose-300/60"
        />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">{t('appHome.linkModeLabel')}</span>
            <div role="group" aria-label={t('appHome.linkModeLabel')} className="flex rounded-xl border border-white/10 bg-black/20 p-0.5">
              {kindButton('music', t('appHome.linkModeStage'), Mic2)}
              {kindButton('video', t('appHome.linkModeVideo'), Clapperboard)}
            </div>
          </div>
          <button
            type="submit"
            disabled={!draft.trim() || busy}
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-rose-300 px-4 py-2 text-xs font-extrabold text-black transition hover:brightness-110 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Play aria-hidden="true" className="h-4 w-4" fill="currentColor" />}
            {busy ? t('appHome.linkResolving') : t('appHome.linkSubmit')}
          </button>
        </div>
        <p className="text-[11px] leading-5 text-slate-500">{kind === 'music' ? t('appHome.linkModeStageHint') : t('appHome.linkModeVideoHint')}</p>
      </form>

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

      {songs.length > 0 && (
        <details className="group rounded-xl border border-white/10 bg-black/10">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-bold text-slate-300 transition hover:text-white">
            <span>{t('appHome.linkManage', { count: songs.length })}</span>
            <span aria-hidden="true" className="text-slate-500 transition group-open:rotate-180">▾</span>
          </summary>
          <ul className="max-h-72 space-y-1 overflow-y-auto px-2 pb-2">
            {songs.map(song => {
              const isCurrent = currentSongId === song.id;
              const artist = typeof song.artists[0] === 'string' ? song.artists[0] : song.artists[0]?.name || 'YouTube';
              const songKind: Kind = song.youtubeVideoKind === 'video' ? 'video' : 'music';
              return (
                <li key={song.id} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 ${isCurrent ? 'bg-rose-400/10' : 'hover:bg-white/[0.04]'}`}>
                  <button
                    type="button"
                    onClick={() => onPlay(song, songs)}
                    aria-label={t('appHome.playAria', { title: song.title, artist })}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/10 text-rose-200 transition hover:bg-rose-400/15"
                  >
                    <Play aria-hidden="true" className="h-3.5 w-3.5" fill="currentColor" />
                  </button>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-bold text-white">{song.title}</span>
                    <span className="block truncate text-[10px] text-slate-500">{artist}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setKind(song.id, songKind === 'music' ? 'video' : 'music')}
                    aria-label={t('appHome.linkToggleModeAria', { title: song.title })}
                    title={t('appHome.linkToggleModeAria', { title: song.title })}
                    className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-white/10 px-2 text-[10px] font-bold text-slate-300 transition hover:bg-white/[0.06] hover:text-white"
                  >
                    {songKind === 'music' ? <Mic2 aria-hidden="true" className="h-3 w-3" /> : <Clapperboard aria-hidden="true" className="h-3 w-3" />}
                    {songKind === 'music' ? t('appHome.linkModeStage') : t('appHome.linkModeVideo')}
                  </button>
                  <button
                    type="button"
                    onClick={() => removeSong(song.id)}
                    aria-label={t('appHome.linkRemoveAria', { title: song.title })}
                    title={t('appHome.linkRemove')}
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
                <span className="text-[11px] text-rose-200">{t('appHome.linkClearConfirm')}</span>
                <button type="button" onClick={() => setConfirmClear(false)} className="rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-slate-400 transition hover:bg-white/5 hover:text-white">{t('appHome.later')}</button>
                <button type="button" onClick={() => { setConfirmClear(false); setNotice(null); clear(); }} className="rounded-lg border border-rose-400/30 bg-rose-400/10 px-2.5 py-1.5 text-[11px] font-bold text-rose-200 transition hover:bg-rose-400/20">{t('appHome.linkClearAll')}</button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirmClear(true)} className="rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-slate-500 transition hover:bg-white/5 hover:text-rose-200">{t('appHome.linkClearAll')}</button>
            )}
          </div>
        </details>
      )}
    </section>
  );
}
