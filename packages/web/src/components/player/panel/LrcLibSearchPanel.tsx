import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Loader2, Search } from 'lucide-react';
import {
  buildLyricSearchQuery,
  DEFAULT_MATCH_THRESHOLD,
  scoreCandidate,
  type LrcLibTrack,
} from '@echora/core';

// src/components/player/panel/LrcLibSearchPanel.tsx
// The listener's own LRCLIB search, under 線上歌詞匹配 in the 歌詞資訊 tab. When the automatic match
// finds nothing (or the wrong recording), they search LRCLIB the way they would on lrclib.net and
// pick the record they recognise. The results are ordered by how well they fit the playing song, so
// the likely one is on top, but the choice is theirs.

export type LrcLibSearchPanelProps = {
  /** The playing song, for the starting query and for ranking the results. */
  songTitle: string;
  songArtist: string;
  /** Seconds. */
  songDuration?: number;
  onSearch: (query: string, signal: AbortSignal) => Promise<LrcLibTrack[]>;
  /** False when the record could not be applied. */
  onApply: (track: LrcLibTrack) => boolean;
};

type SearchState =
  | { status: 'idle' }
  | { status: 'searching' }
  | { status: 'done'; results: LrcLibTrack[] }
  | { status: 'failed' };

const formatDuration = (seconds?: number) => {
  if (!seconds || !Number.isFinite(seconds)) return '';
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

/** First line of actual lyric text, timestamps stripped, as a recognisable preview. */
const firstLyricLine = (track: LrcLibTrack) => {
  const source = track.syncedLyrics || track.plainLyrics || '';
  for (const raw of source.split('\n')) {
    const text = raw.replace(/\[[^\]]*\]/g, '').trim();
    if (text) return text;
  }
  return '';
};

const resultKey = (track: LrcLibTrack, index: number) => (
  track.id !== undefined ? String(track.id) : `${track.name}-${track.artistName}-${index}`
);

export default function LrcLibSearchPanel({
  songTitle,
  songArtist,
  songDuration,
  onSearch,
  onApply,
}: LrcLibSearchPanelProps) {
  const { t } = useTranslation();
  // The cleaned title and artist, the same query the automatic match starts from, so the box
  // opens on something that works and the listener only edits what was wrong.
  const songQuery = useMemo(
    () => buildLyricSearchQuery({ title: songTitle, artist: songArtist }),
    [songTitle, songArtist],
  );
  const initialQuery = [songQuery.title, songQuery.artist].filter(Boolean).join(' ');
  const [query, setQuery] = useState(initialQuery);
  const [state, setState] = useState<SearchState>({ status: 'idle' });
  const [appliedKey, setAppliedKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);

  // A new song starts a new search: fresh query, no stale results from the last track.
  useEffect(() => {
    requestRef.current?.abort();
    setQuery(initialQuery);
    setState({ status: 'idle' });
    setAppliedKey(null);
    setFailedKey(null);
  }, [initialQuery]);

  useEffect(() => () => requestRef.current?.abort(), []);

  const runSearch = async (event?: FormEvent) => {
    event?.preventDefault();
    const term = query.trim();
    if (!term) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setState({ status: 'searching' });
    setAppliedKey(null);
    setFailedKey(null);
    try {
      const results = await onSearch(term, controller.signal);
      if (controller.signal.aborted) return;
      setState({ status: 'done', results });
    } catch {
      if (controller.signal.aborted) return;
      setState({ status: 'failed' });
    }
  };

  // Best fit for the playing song first; records without timed lyrics last, since they cannot be
  // shown on the stage.
  const ranked = useMemo(() => {
    if (state.status !== 'done') return [];
    const scoringQuery = { title: songQuery.title, artist: songQuery.artist, duration: songDuration };
    return state.results
      .map((track, index) => ({
        track,
        key: resultKey(track, index),
        score: scoreCandidate(track, scoringQuery).score,
        usable: Boolean(track.syncedLyrics),
      }))
      .sort((left, right) => (Number(right.usable) - Number(left.usable)) || (right.score - left.score));
  }, [state, songQuery, songDuration]);
  const bestKey = ranked[0]?.usable && ranked[0].score >= DEFAULT_MATCH_THRESHOLD ? ranked[0].key : null;

  const apply = (track: LrcLibTrack, key: string) => {
    if (onApply(track)) {
      setAppliedKey(key);
      setFailedKey(null);
    } else {
      setFailedKey(key);
    }
  };

  return (
    <div className="rounded-xl border border-white/10 bg-black/15 px-3 py-2.5" data-testid="lrclib-search">
      <p className="text-xs font-bold text-white">{t('panel.lrclibSearch')}</p>
      <p className="mt-0.5 text-[10px] leading-4 text-slate-400">{t('panel.lrclibSearchHint')}</p>

      <form onSubmit={runSearch} className="mt-2 flex gap-2" role="search">
        <input
          type="search"
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder={t('panel.lrclibSearchPlaceholder')}
          aria-label={t('panel.lrclibSearchPlaceholder')}
          enterKeyHint="search"
          className="h-9 min-w-0 flex-1 rounded-lg border border-white/10 bg-[#0b1218] px-2.5 text-[11px] text-slate-200 outline-none transition focus:border-[#62f5c4]"
        />
        <button
          type="submit"
          disabled={!query.trim() || state.status === 'searching'}
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-white/10 px-3 text-[11px] font-bold text-slate-100 transition hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {state.status === 'searching'
            ? <Loader2 aria-hidden="true" size={12} className="animate-spin" />
            : <Search aria-hidden="true" size={12} />}
          {state.status === 'searching' ? t('panel.lrclibSearching') : t('panel.lrclibSearchButton')}
        </button>
      </form>

      <div aria-live="polite" className="mt-2 text-[10px] font-semibold">
        {state.status === 'failed' && <p className="text-rose-300">{t('panel.lrclibSearchFailed')}</p>}
        {state.status === 'done' && ranked.length === 0 && <p className="text-slate-400">{t('panel.lrclibNoResults')}</p>}
        {state.status === 'done' && ranked.length > 0 && (
          <p className="text-slate-500">{t('panel.lrclibResultCount', { count: ranked.length })}</p>
        )}
      </div>

      {ranked.length > 0 && (
        <ul className="mt-1.5 max-h-72 space-y-1.5 overflow-y-auto pr-0.5" aria-label={t('panel.lrclibResults')}>
          {ranked.map(({ track, key, usable }) => {
            const applied = appliedKey === key;
            const preview = firstLyricLine(track);
            const kind = track.syncedLyrics
              ? t('panel.lrclibSynced')
              : track.instrumental
                ? t('panel.lrclibInstrumental')
                : track.plainLyrics
                  ? t('panel.lrclibPlainOnly')
                  : t('panel.lrclibNoLyrics');
            return (
              <li
                key={key}
                className={`rounded-lg border px-2.5 py-2 ${applied ? 'border-[#62f5c4]/60 bg-[#62f5c4]/10' : 'border-white/10 bg-white/[0.03]'}`}
              >
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[11px] font-bold text-white" title={track.name}>
                      {track.name}
                      {bestKey === key && (
                        <span className="ml-1.5 rounded bg-[#62f5c4]/15 px-1 py-px text-[9px] font-extrabold text-[#62f5c4]">
                          {t('panel.lrclibBestMatch')}
                        </span>
                      )}
                    </p>
                    <p className="truncate text-[10px] text-slate-400">
                      {[track.artistName, track.albumName].filter(Boolean).join(' · ')}
                    </p>
                    <p className="mt-0.5 text-[10px] text-slate-500">
                      {[formatDuration(track.duration), kind].filter(Boolean).join(' · ')}
                    </p>
                    {preview && <p className="mt-0.5 truncate text-[10px] italic text-slate-500">{preview}</p>}
                    {failedKey === key && <p className="mt-0.5 text-[10px] text-rose-300">{t('panel.lrclibApplyFailed')}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={() => apply(track, key)}
                    disabled={!usable || applied}
                    title={usable ? undefined : t('panel.lrclibUnusable')}
                    aria-label={`${t('panel.lrclibApply')}：${track.name} - ${track.artistName}`}
                    className="flex h-8 shrink-0 items-center gap-1 rounded-lg bg-[#62f5c4] px-2.5 text-[10px] font-extrabold text-black transition hover:brightness-110 disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-slate-400"
                  >
                    {applied && <Check aria-hidden="true" size={11} />}
                    {applied ? t('panel.lrclibApplied') : t('panel.lrclibApply')}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
