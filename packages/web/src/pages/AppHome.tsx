import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Check, LayoutGrid, Library, Link2, Orbit, Play, Search, Settings2, X } from 'lucide-react';
import { usePlayer } from '../contexts/PlayerContext';
import YouTubeFailureMessage from '../components/YouTubeFailureMessage';
import { type Song } from '@echora/core';
import { useSpotifyCredentialStore } from '../store/spotifyCredentialStore';
import { spotifyRedirectUri } from '../integrations/spotifyAuth';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { LOCAL_DEMO_SONGS } from '../store/localDemoSongs';
import { consumeLandingHandoff } from '../utils/landingHandoff';
import { CarouselSkeleton, CoverImage } from '../components/LoadingSkeletons';
import BrandMark from '../components/BrandMark';
import { isSourceId, shouldResetSearchOnSourceChange } from '../utils/sourceState';
import { useUploadedTracksStore } from '../store/uploadedTracks';
import UploadMusicPanel from '../components/UploadMusicPanel';
import YouTubeLinkPanel from '../components/YouTubeLinkPanel';
import { useYouTubeLinksStore } from '../store/youtubeLinks';
import { YOUTUBE_LINK_ARTIST_ID } from '../utils/youtubeLinks';

const Carousel3D = lazy(() => import('../components/Carousel3D').then(module => ({ default: module.Carousel3D })));

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const FEATURED_SONGS: Song[] = [
  {
    id: 'sp_1', title: 'Starboy', artists: [{ id: '1', name: 'The Weeknd, Daft Punk' }],
    album: { id: 'alb_1', name: 'Starboy' }, durationMs: 230000,
    source: 'spotify',
  },
  {
    id: 'sp_2', title: 'Blinding Lights', artists: [{ id: '1', name: 'The Weeknd' }],
    album: { id: 'alb_2', name: 'After Hours' }, durationMs: 200000,
    source: 'spotify',
  },
  {
    id: 'yt_1', title: '夜に駆ける', artists: [{ id: '2', name: 'YOASOBI' }],
    album: { id: 'alb_3', name: 'THE BOOK' }, durationMs: 261000,
    source: 'ytmusic', audioUrl: 'by4SYYWlhEs', youtubeVideoKind: 'music',
  },
  {
    id: 'yt_2', title: 'First Love', artists: [{ id: '3', name: 'Utada Hikaru' }],
    album: { id: 'alb_4', name: 'First Love' }, durationMs: 257000,
    source: 'ytmusic', audioUrl: 'o1sUaVJUeB0', youtubeVideoKind: 'music',
  },
  {
    id: 'sp_3', title: 'Die With A Smile', artists: [{ id: '4', name: 'Lady Gaga, Bruno Mars' }],
    album: { id: 'alb_5', name: 'Die With A Smile' }, durationMs: 251000,
    source: 'spotify',
  },
  {
    id: 'yt_3', title: 'アイドル', artists: [{ id: '2', name: 'YOASOBI' }],
    album: { id: 'alb_6', name: 'Idol' }, durationMs: 213000,
    source: 'ytmusic', audioUrl: 'ZRtdQ81jPUQ', youtubeVideoKind: 'music',
  },
  ...LOCAL_DEMO_SONGS,
];

// Connected music comes first; the local demo catalogue is the fallback and is listed last.
const sources = [
  { id: 'ytmusic' as const, labelKey: 'appHome.ytSource', dot: 'bg-[#ff3d57]' },
];

export default function AppHome() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const {
    currentSong, play, setPlaylist, playlist, selectedPlaylistId, loadedPlaylistId, recentSongs,
    activeSource, setActiveSource, spotifyConnected, spotifyError, connectSpotify, disconnectSpotify,
    youtubeConnected, youtubeError, youtubeConnectionState, youtubeProfile, userPlaylists, isSyncingLibrary, libraryError, lastLibrarySyncAt, loadSourcePlaylists, connectYouTube, switchYouTubeAccount, disconnectYouTube,
    spotifySearchResults, spotifySearchQuery, spotifySearching, searchSpotifySongs, importSpotifyPlaylistLink,
  } = usePlayer();

  const [searchQuery, setSearchQuery] = useState('');
  const [playlistLink, setPlaylistLink] = useState('');
  const [playlistLinkBusy, setPlaylistLinkBusy] = useState(false);
  const [playlistLinkNotice, setPlaylistLinkNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showConnectModal, setShowConnectModal] = useState(false);
  const [showDemoArrivalHint, setShowDemoArrivalHint] = useState(false);
  const [songViewMode, setSongViewMode] = useState<'3d' | 'grid'>(() => {
    if (typeof window === 'undefined') return '3d';
    return window.localStorage.getItem('echora.song-view-mode') === 'grid' ? 'grid' : '3d';
  });
  const [focusedSongIndex, setFocusedSongIndex] = useState(0);
  const [connectionNotice, setConnectionNotice] = useState(false);
  const connectModalRef = useRef<HTMLDivElement>(null);
  const previousSourceRef = useRef(activeSource);
  const closeConnectModal = useCallback(() => setShowConnectModal(false), []);
  // Subscribe rather than read once: pasting a Client ID on the Settings page must reveal the
  // Spotify source without a reload.
  const spotifyAvailable = useSpotifyCredentialStore((state) => Boolean(state.clientId));
  const uploadedSongs = useUploadedTracksStore(state => state.songs);
  const uploadsReady = useUploadedTracksStore(state => state.status === 'ready');
  const linkSongs = useYouTubeLinksStore(state => state.songs);

  // Inline Spotify Client ID, so the whole connection stays in this one dialog: the listener never
  // has to walk to Settings, paste the ID, come back, and start the OAuth flow from scratch.
  const [spotifyDraft, setSpotifyDraft] = useState('');
  const [spotifyDraftNotice, setSpotifyDraftNotice] = useState<'' | 'saved' | 'invalid'>('');
  const [spotifyRedirectCopied, setSpotifyRedirectCopied] = useState(false);

  const saveSpotifyClientId = () => {
    const result = useSpotifyCredentialStore.getState().setClientId(spotifyDraft.trim());
    if (!result.ok) {
      setSpotifyDraftNotice('invalid');
      return;
    }
    setSpotifyDraft('');
    setSpotifyDraftNotice('saved');
    // A new Client ID is a different Spotify app: any previous session belongs to the old app.
    if (spotifyConnected) disconnectSpotify();
  };

  const copySpotifyRedirect = async () => {
    try {
      await navigator.clipboard.writeText(spotifyRedirectUri);
      setSpotifyRedirectCopied(true);
      window.setTimeout(() => setSpotifyRedirectCopied(false), 2000);
    } catch {
      setSpotifyRedirectCopied(false);
    }
  };

  useDialogFocus(showConnectModal, connectModalRef, closeConnectModal);

  useEffect(() => {
    const handleBeforeInstall = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
  }, []);

  useEffect(() => {
    if (activeSource === 'spotify' && !spotifyAvailable) setActiveSource('ytmusic');
  }, [activeSource, setActiveSource, spotifyAvailable]);

  useEffect(() => {
    if (previousSourceRef.current !== activeSource) {
      setSearchQuery('');
      previousSourceRef.current = activeSource;
    }
  }, [activeSource]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const sourceParam = params.get('source');
    if (isSourceId(sourceParam)) {
      setActiveSource(sourceParam);
    }
    // ?demo=1 is the landing page's "開始體驗" target: drop the visitor into the
    // demo catalog selection. localStorage history is only an auxiliary hint —
    // the URL param always wins so the demo entry stays deterministic.
    let paramsChanged = false;
    if (params.get('demo') === '1') {
      setActiveSource('local');
      params.delete('demo');
      paramsChanged = true;
      // Arriving straight from a demo link (no landing hand-off to the player): one line that
      // says where you are and what connecting would add, then it can be dismissed.
      setShowDemoArrivalHint(true);
      // The landing page performs a demo track; if the visitor arrived from
      // its CTA, keep that song running at the same second so the stage
      // simply expands into the player instead of restarting.
      const handoff = consumeLandingHandoff();
      const handoffSong = handoff ? LOCAL_DEMO_SONGS.find(song => song.id === handoff.songId) : null;
      if (handoff && handoffSong) {
        setPlaylist(LOCAL_DEMO_SONGS);
        play(handoffSong, LOCAL_DEMO_SONGS);
        usePlayer.getState().seek(handoff.time);
        // The landing only makes sound after an explicit opt-in. Without it, arriving at full
        // volume is an ambush (and likely blocked anyway): land paused on the same second with
        // the player's own play button as the one obvious next step.
        if (!handoff.soundEnabled) usePlayer.getState().pause();
        navigate('/player?demo=1', { replace: true, state: { demo: true } });
        return;
      }
    }
    if (params.get('connect') === '1') {
      setShowConnectModal(true);
      params.delete('connect');
      paramsChanged = true;
    }
    if (paramsChanged) {
      const nextQuery = params.toString();
      window.history.replaceState({}, document.title, `${location.pathname}${nextQuery ? `?${nextQuery}` : ''}${location.hash}`);
    }
    if (location.hash === '#explore-library') {
      const frame = window.requestAnimationFrame(() => document.getElementById('explore-library')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      return () => window.cancelAnimationFrame(frame);
    }
  }, [location.hash, location.pathname, location.search, setActiveSource]);

  useEffect(() => {
    if (typeof window !== 'undefined') window.localStorage.setItem('echora.song-view-mode', songViewMode);
  }, [songViewMode]);

  const sourceSongs = useMemo(() => {
    if (activeSource === 'spotify') {
      // A connected Spotify account searches the real catalogue; without one there is nothing to
      // search, so the page shows the connection prompt instead of demo rows.
      if (spotifySearchResults.length) return spotifySearchResults;
      if (playlist.length && playlist.every(song => song.source === 'spotify')) return playlist;
      return spotifyConnected ? [] : FEATURED_SONGS.filter(song => song.source === 'spotify');
    }
    if (activeSource === 'upload') return uploadedSongs;
    if (activeSource === 'link') return linkSongs;
    if (activeSource !== 'ytmusic') return FEATURED_SONGS.filter(song => song.source === activeSource);
    if (!youtubeConnected) return FEATURED_SONGS.filter(song => song.source === 'ytmusic');
    if (!selectedPlaylistId || loadedPlaylistId !== selectedPlaylistId) return [];
    return playlist.filter(song => song.source === 'ytmusic');
  }, [activeSource, loadedPlaylistId, playlist, selectedPlaylistId, youtubeConnected, spotifyConnected, spotifySearchResults, uploadedSongs, linkSongs]);

  // Spotify results are already the answer to a query; filtering them again would hide rows the
  // API deliberately ranked. The other sources still filter locally, as they always have.
  const filteredSongs = useMemo(() => {
    if (activeSource === 'spotify') return sourceSongs;
    return sourceSongs.filter(song => {
      if (!searchQuery.trim()) return true;
      const query = searchQuery.toLowerCase();
      const artist = typeof song.artists[0] === 'string' ? song.artists[0] : song.artists[0]?.name || '';
      return `${song.title} ${artist} ${song.album?.name || ''}`.toLowerCase().includes(query);
    });
  }, [activeSource, searchQuery, sourceSongs]);

  // Spotify is the one source whose search costs a request (and a rate-limit slot), so it runs on
  // submit rather than on every keystroke. The YouTube/local boxes stay client-side filters.
  const submitSearch = () => {
    if (activeSource !== 'spotify') return;
    void searchSpotifySongs(searchQuery);
  };

  const openPlaylistLink = async () => {
    const input = playlistLink.trim();
    if (!input || playlistLinkBusy) return;
    setPlaylistLinkBusy(true);
    setPlaylistLinkNotice(null);
    const result = await importSpotifyPlaylistLink(input);
    setPlaylistLinkBusy(false);
    if (result.ok) {
      setPlaylistLink('');
      setPlaylistLinkNotice({ tone: 'ok', text: t('appHome.spotifyLinkOpened', { name: result.name, count: result.trackCount }) });
      return;
    }
    const text = result.reason === 'contents_unavailable'
      ? t('appHome.spotifyLinkUnavailable', { name: result.name })
      : result.reason === 'not_a_playlist_link'
        ? t('appHome.spotifyLinkInvalid')
        : result.reason === 'not_connected'
          ? t('appHome.spotifyLinkNotConnected')
          : t('appHome.spotifyLinkFailed');
    setPlaylistLinkNotice({ tone: 'error', text });
  };

  useEffect(() => {
    setFocusedSongIndex(index => Math.min(index, Math.max(0, filteredSongs.length - 1)));
  }, [filteredSongs.length]);

  // A popup never navigates, so there is no `?youtube=connected` to read on the way back: the only
  // observable event left is the store reaching `synced`. Rising edge only, otherwise every re-render
  // while connected would re-toast.
  const wasSynced = useRef(false);
  useEffect(() => {
    const synced = youtubeConnectionState === 'synced';
    if (synced && !wasSynced.current) setConnectionNotice(true);
    wasSynced.current = synced;
  }, [youtubeConnectionState]);

  useEffect(() => {
    if (!connectionNotice) return;
    const timer = window.setTimeout(() => setConnectionNotice(false), 5000);
    return () => window.clearTimeout(timer);
  }, [connectionNotice]);

  // Spotify's OAuth return reloads the page, so there is no in-page event to wait for: the observable
  // edge is the session arriving. Reopening the same dialog shows the connected state and hands the
  // listener straight to their music, instead of dropping them back on the demo catalogue.
  const wasSpotifyConnected = useRef(false);
  useEffect(() => {
    if (spotifyConnected && !wasSpotifyConnected.current) {
      setShowConnectModal(true);
      setSpotifyDraftNotice('');
      // The connect flow ends on the listener's own music, not on the local demo source.
      if (activeSource === 'local') setActiveSource('spotify');
    }
    wasSpotifyConnected.current = spotifyConnected;
  }, [spotifyConnected, activeSource, setActiveSource]);

  const handleInstall = async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    setDeferredPrompt(null);
  };

  const handlePlaySong = (song: Song) => {
    const sourcePlaylist = sourceSongs.filter(item => item.source === song.source);
    setPlaylist(sourcePlaylist);
    play(song, sourcePlaylist);
    navigate(song.source === 'local' ? '/player?demo=1' : '/player', song.source === 'local' ? { state: { demo: true } } : undefined);
  };

  const changeSource = (source: typeof activeSource) => {
    if (shouldResetSearchOnSourceChange(activeSource, source)) setSearchQuery('');
    setActiveSource(source);
  };

  const syncCopy = youtubeConnectionState === 'syncing' || isSyncingLibrary
    ? t('appHome.syncingLibrary')
    : youtubeConnectionState === 'expired'
      ? t('appHome.authExpired')
      : lastLibrarySyncAt
        ? t('appHome.syncedPlaylists', { count: userPlaylists.length })
        : t('appHome.notSynced');
  const selectedPlaylist = userPlaylists.find(item => item.id === selectedPlaylistId);
  // Auxiliary restore hint (localStorage): if the visitor played a demo song
  // before, offer to continue it instead of restarting from the first track.
  const lastLocalDemoSong = useMemo(
    () => recentSongs.find(song => song.source === 'local' && LOCAL_DEMO_SONGS.some(demo => demo.id === song.id)) || null,
    [recentSongs],
  );
  // Compact console copy (the /app shell intentionally reads like a tool, not a
  // landing page: no marketing headline, just context + the next action).
  const consoleCopy = activeSource === 'ytmusic'
    ? youtubeConnected
      ? { eyebrow: t('appHome.yourYtMusic'), description: selectedPlaylist ? t('appHome.consoleYtPlaying', { name: selectedPlaylist.name }) : t('appHome.consoleYtSyncing'), primary: currentSong ? t('appHome.backToStage') : t('appHome.openMyLibrary'), secondary: t('appHome.syncMyLibrary') }
      : { eyebrow: t('appHome.tryStageFirst'), description: t('appHome.consoleYtConnect'), primary: t('appHome.connectMusic'), secondary: t('appHome.playDemoNow') }
    : activeSource === 'link'
      ? linkSongs.length
        ? { eyebrow: t('appHome.linkEyebrow'), description: t('appHome.consoleLinkReady', { count: linkSongs.length }), primary: currentSong && linkSongs.some(song => song.id === currentSong.id) ? t('appHome.backToStage') : t('appHome.linkPlayAll'), secondary: t('appHome.linkPasteMore') }
        : { eyebrow: t('appHome.linkEyebrow'), description: t('appHome.consoleLinkEmpty'), primary: t('appHome.linkPasteFirst'), secondary: t('appHome.playDemoNow') }
    : activeSource === 'upload'
      ? uploadedSongs.length
        ? { eyebrow: t('appHome.uploadEyebrow'), description: t('appHome.consoleUploadReady', { count: uploadedSongs.length }), primary: currentSong?.source === 'upload' ? t('appHome.backToStage') : t('appHome.uploadPlayAll'), secondary: t('appHome.uploadMore') }
        : { eyebrow: t('appHome.uploadEyebrow'), description: t('appHome.consoleUploadEmpty'), primary: t('appHome.uploadChoose'), secondary: t('appHome.playDemoNow') }
    : activeSource === 'spotify'
      ? { eyebrow: t('appHome.spotifyDisabled'), description: t('appHome.consoleSpotifyDisabled'), primary: t('appHome.connectMusic'), secondary: t('appHome.tryShowcaseStage') }
      : lastLocalDemoSong
        ? { eyebrow: t('appHome.localShowcase'), description: t('appHome.consoleLocalContinue', { title: lastLocalDemoSong.title }), primary: t('appHome.continueLast'), secondary: t('appHome.playMyMusic') }
        : { eyebrow: t('appHome.localShowcase'), description: t('appHome.consoleLocalDefault'), primary: t('appHome.playDemoNow'), secondary: t('appHome.connectMusic') };

  const openUploadPicker = () => {
    document.querySelector<HTMLInputElement>('[data-testid="upload-music-input"]')?.click();
  };

  const focusLinkInput = () => {
    const input = document.getElementById('youtube-link-input');
    input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    input?.focus({ preventScroll: true });
  };

  const playLinkSong = (song: Song, queue: Song[]) => {
    setPlaylist(queue);
    play(song, queue);
    navigate('/player');
  };

  const handleHeroPrimary = () => {
    if (activeSource === 'link') {
      if (currentSong && linkSongs.some(song => song.id === currentSong.id)) { navigate('/player'); return; }
      if (linkSongs[0]) { playLinkSong(linkSongs[0], linkSongs); return; }
      focusLinkInput();
      return;
    }
    if (activeSource === 'upload') {
      if (currentSong?.source === 'upload') { navigate('/player'); return; }
      if (uploadedSongs[0]) { handlePlaySong(uploadedSongs[0]); return; }
      openUploadPicker();
      return;
    }
    if (currentSong) { navigate('/player'); return; }
    if (activeSource === 'ytmusic' && youtubeConnected) { navigate('/library'); return; }
    // Connected music is the primary path: without a connection, the primary action opens the
    // unified connection dialog, and the demo catalogue is the secondary "try it first" option.
    if (activeSource === 'local') {
      const demoSong = lastLocalDemoSong || LOCAL_DEMO_SONGS[0];
      if (demoSong) {
        setPlaylist(LOCAL_DEMO_SONGS);
        play(demoSong, LOCAL_DEMO_SONGS);
        navigate('/player?demo=1', { state: { demo: true } });
        return;
      }
    }
    setShowConnectModal(true);
  };

  const handleHeroSecondary = () => {
    if (activeSource === 'link') {
      if (linkSongs.length) { focusLinkInput(); return; }
      changeSource('local');
      return;
    }
    if (activeSource === 'upload') {
      if (uploadedSongs.length) { openUploadPicker(); return; }
      changeSource('local');
      return;
    }
    if (activeSource === 'ytmusic' && youtubeConnected) { void loadSourcePlaylists(); return; }
    if (activeSource === 'ytmusic' && !youtubeConnected) {
      // Secondary action on the unconnected console is the demo-first experience.
      const demoPlaylist = FEATURED_SONGS.filter(song => song.source === 'ytmusic');
      const demoSong = demoPlaylist[0];
      if (demoSong) {
        setPlaylist(demoPlaylist);
        play(demoSong, demoPlaylist);
        navigate('/player?demo=1', { state: { demo: true } });
        return;
      }
      setShowConnectModal(true);
      return;
    }
    if (activeSource === 'local') { setShowConnectModal(true); return; }
    changeSource('ytmusic');
  };

  const requestViewMode = (mode: '3d' | 'grid') => {
    setSongViewMode(mode);
  };

  return (
    <div className="min-h-dvh overflow-x-hidden bg-[#07090e] text-slate-100 selection:bg-[#62f5c4] selection:text-black">
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -left-40 -top-56 h-[32rem] w-[32rem] rounded-full bg-emerald-500/10 blur-[120px]" />
        <div className="absolute -bottom-64 -right-32 h-[34rem] w-[34rem] rounded-full bg-indigo-600/10 blur-[130px]" />
      </div>

      <header className="sticky top-0 z-40 border-b border-white/[0.07] bg-[#07090e]/80 backdrop-blur-2xl">
        <div className="mx-auto flex h-[76px] max-w-[1440px] items-center justify-between px-5 sm:px-8 lg:px-12">
          <button type="button" onClick={() => navigate('/app')} className="group flex items-center gap-3 text-left">
            <BrandMark size={40} className="transition-transform group-hover:rotate-6" />
            <span>
              <span className="flex items-center gap-2 font-heading text-lg font-extrabold tracking-tight text-white">ECHORA <span className="rounded-full border border-[#62f5c4]/25 bg-[#62f5c4]/10 px-1.5 py-0.5 font-sans text-[9px] font-bold tracking-wide text-[#62f5c4]">STAGE</span></span>
              <span className="hidden text-[10px] font-medium tracking-[0.16em] text-slate-500 sm:block">LYRICS / LIGHT / MOTION</span>
            </span>
          </button>

          <nav className="hidden items-center gap-1 rounded-2xl border border-white/[0.07] bg-white/[0.03] p-1 md:flex" aria-label={t('appHome.navAria')}>
            <button type="button" onClick={() => navigate('/')} className="rounded-xl px-4 py-2 text-xs font-semibold text-slate-400 transition hover:text-white">{t('appHome.navHome')}</button>
            <button type="button" className="rounded-xl bg-white/[0.09] px-4 py-2 text-xs font-bold text-white">{t('appHome.navExplore')}</button>
            <button type="button" onClick={() => navigate('/library')} className="rounded-xl px-4 py-2 text-xs font-semibold text-slate-400 transition hover:text-white">{t('appHome.navMyMusic')}</button>
            <button type="button" onClick={() => navigate('/settings')} className="rounded-xl px-4 py-2 text-xs font-semibold text-slate-400 transition hover:text-white">{t('appHome.navSettings')}</button>
          </nav>

          <div className="flex items-center gap-2">
            {/* The connect action used to live only on /library and behind a secondary button that
                said 「播放自己的音樂」 - a name that describes playback, not the sign-in it actually
                opens. It is the one thing a new visitor has to do, so it sits in the chrome: accent
                while disconnected, a quiet connected state afterwards. */}
            {!youtubeConnected && (
              <button
                type="button"
                onClick={() => setShowConnectModal(true)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-[#62f5c4] px-3 py-2 text-xs font-extrabold text-black shadow-[0_6px_20px_rgba(98,245,196,0.25)] transition hover:brightness-110 active:scale-95 sm:px-4"
              >
                <Link2 aria-hidden="true" className="h-4 w-4" />
                {t('appHome.navConnect')}
              </button>
            )}
            {youtubeConnected && (
              <button
                type="button"
                onClick={() => setShowConnectModal(true)}
                className="hidden min-h-11 items-center gap-1.5 rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-xs font-bold text-emerald-200 transition hover:bg-emerald-400/20 active:scale-95 sm:inline-flex"
              >
                <Check aria-hidden="true" className="h-4 w-4" />
                {t('appHome.navConnect')}
              </button>
            )}
            {youtubeConnected && youtubeProfile && <div className="hidden items-center gap-2 rounded-full border border-[#ff3d57]/30 bg-[#ff3d57]/10 px-2 py-1 sm:flex"><span className="relative"><img src={youtubeProfile.avatarUrl} alt={t('appHome.ytAvatarAlt')} className="h-7 w-7 rounded-full object-cover" /><span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 animate-pulse rounded-full bg-emerald-400 ring-2 ring-[#111720]" /></span><span className="max-w-24 truncate text-[11px] font-bold text-white">{youtubeProfile.name}</span></div>}
            {deferredPrompt && <button type="button" onClick={handleInstall} className="hidden rounded-xl border border-[#62f5c4]/25 bg-[#62f5c4]/10 px-3 py-2 text-xs font-bold text-[#62f5c4] transition hover:bg-[#62f5c4]/20 sm:block">{t('appHome.addToHome')}</button>}
            <button type="button" onClick={() => navigate('/library')} className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] text-slate-300 transition hover:border-[#62f5c4]/40 hover:bg-[#62f5c4]/10 hover:text-[#62f5c4] active:scale-95 md:hidden" aria-label={t('appHome.myLibraryAria')}>
              <Library aria-hidden="true" className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => navigate('/settings')} className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] text-slate-400 transition hover:border-white/20 hover:text-white active:scale-90" aria-label={t('appHome.navSettings')}><Settings2 aria-hidden="true" className="h-4 w-4" /></button>
          </div>
        </div>
      </header>

      {connectionNotice && <div role="status" aria-live="polite" className="fixed right-5 top-24 z-50 flex items-center gap-3 rounded-2xl border border-emerald-400/30 bg-[#111720]/95 px-4 py-3 text-sm font-bold text-white shadow-2xl backdrop-blur-xl"><span className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-400/20 text-emerald-300"><Check aria-hidden="true" className="h-4 w-4" /></span>
<span>{t('appHome.ytConnectedNotice')}</span></div>}

      <main className="relative z-10 mx-auto max-w-[1440px] space-y-7 px-5 pb-[calc(8rem+env(safe-area-inset-bottom))] pt-5 sm:space-y-10 sm:px-8 sm:pb-36 sm:pt-7 lg:px-12 lg:pt-12">
        {showDemoArrivalHint && (
          <div role="status" className="flex items-center gap-3 rounded-2xl border border-[#62f5c4]/25 bg-[#62f5c4]/[0.07] px-4 py-2.5 text-[12px] leading-5 text-slate-200">
            <p className="min-w-0 flex-1">{t('appHome.demoArrivalHint')}</p>
            <button type="button" onClick={() => setShowConnectModal(true)} className="btn-spring shrink-0 rounded-lg bg-[#62f5c4] px-3 py-1.5 text-[11px] font-extrabold text-black transition hover:brightness-110 active:scale-95">{t('appHome.navConnect')}</button>
            <button type="button" onClick={() => setShowDemoArrivalHint(false)} aria-label={t('appHome.demoArrivalDismiss')} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white/10 hover:text-white active:scale-90">
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        )}
        {/* Compact playback console: context + next action, no landing hero.
            (The marketing narrative lives on the landing page only.) */}
        <section aria-label={t('appHome.consoleAria')} className="rounded-3xl border border-white/10 bg-white/[0.03] p-4 shadow-xl backdrop-blur-xl sm:p-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-[#62f5c4]/80">
                <span className="h-1.5 w-1.5 rounded-full bg-[#62f5c4] shadow-[0_0_10px_#62f5c4]" aria-hidden="true" /> {consoleCopy.eyebrow}
              </p>
              <p className="mt-1.5 max-w-2xl text-[13px] leading-5 text-slate-300/80">{consoleCopy.description}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={handleHeroPrimary} className="btn-spring inline-flex min-h-11 items-center rounded-xl bg-[#62f5c4] px-4 py-2.5 text-[13px] font-extrabold text-black shadow-[0_8px_24px_rgba(98,245,196,0.22)] transition hover:brightness-110 active:scale-95">
                {consoleCopy.primary}
                <ArrowRight aria-hidden="true" className="ml-1.5 inline-block h-4 w-4 align-[-3px]" />
              </button>
              <button type="button" onClick={handleHeroSecondary} className="hidden min-h-11 items-center rounded-xl border border-white/15 bg-white/[0.05] px-4 py-2.5 text-[13px] font-bold text-white transition hover:bg-white/10 active:scale-95 sm:inline-flex">{consoleCopy.secondary}</button>
              <a href="#explore-library" className="inline-flex min-h-11 items-center rounded-xl px-2 py-2 text-xs font-bold text-slate-300 transition hover:text-[#62f5c4] sm:hidden">{t('appHome.browseShowcase')} <span aria-hidden="true" className="ml-1">↓</span></a>
            </div>
          </div>

          {currentSong && (
            <button type="button" onClick={() => navigate('/player')} className="group mt-4 flex w-full items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-2.5 text-left transition hover:border-[#62f5c4]/35 hover:bg-white/[0.06]" aria-label={t('appHome.backToStageAria', { title: currentSong.title })}>
              <CoverImage src={currentSong.coverUrl} alt="" wrapperClassName="h-12 w-12 shrink-0 overflow-hidden rounded-xl border border-white/10" className="h-full w-full object-cover" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-extrabold text-white transition-colors group-hover:text-[#62f5c4]">{currentSong.title}</span>
                <span className="mt-0.5 block truncate text-[11px] text-slate-400">{typeof currentSong.artists[0] === 'string' ? currentSong.artists[0] : currentSong.artists[0]?.name || t('appHome.unknownArtist')} · {t('appHome.nowPlaying')}</span>
              </span>
              <span className="mr-1 flex h-2 w-2 shrink-0 animate-pulse rounded-full bg-[#62f5c4] shadow-[0_0_8px_#62f5c4]" aria-hidden="true" />
              <Play aria-hidden="true" className="h-4 w-4 shrink-0 text-[#62f5c4]" fill="currentColor" />
            </button>
          )}
        </section>

        <section id="explore-library" className="space-y-6">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <p className="mb-1 text-[11px] font-bold uppercase tracking-[0.18em] text-[#62f5c4]/80">{t('appHome.libraryEyebrow')}</p>
              <h2 className="font-heading text-2xl font-extrabold tracking-tight text-white sm:text-3xl">{t('appHome.exploreHeading')}</h2>
            </div>

            <div className="flex w-full flex-col items-stretch gap-3 sm:w-auto sm:flex-row sm:flex-wrap sm:items-end">
              {/* Music source switcher */}
              <div className="space-y-1"><p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">{t('appHome.yourMusic')}</p><div className="flex w-full flex-wrap rounded-2xl border border-white/[0.1] bg-white/[0.04] p-1 backdrop-blur-md sm:w-fit sm:flex-nowrap" role="group" aria-label={t('appHome.sourceGroupAria')}>
                {[
                  ...sources,
                  { id: 'link' as const, labelKey: 'appHome.linkSource', dot: 'bg-rose-300' },
                  ...(spotifyAvailable ? [{ id: 'spotify' as const, labelKey: 'appHome.spotifySource', dot: 'bg-[#1ed760]' }] : []),
                  { id: 'upload' as const, labelKey: 'appHome.uploadSource', dot: 'bg-sky-300' },
                  { id: 'local' as const, labelKey: 'appHome.localSource', dot: 'bg-amber-300' },
                ].map(source => (
                  <button
                    type="button"
                    key={source.id}
                    onClick={() => changeSource(source.id)}
                    aria-label={t('appHome.switchSourceAria', { label: t(source.labelKey) })}
                    aria-pressed={activeSource === source.id}
                    className={`flex min-h-11 min-w-[calc(50%-0.25rem)] flex-1 items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-bold transition-all duration-200 btn-spring sm:min-w-0 sm:flex-none sm:px-3.5 ${
                      activeSource === source.id
                        ? 'bg-white/[0.12] text-white shadow-lg border border-white/15'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <span className={`h-2 w-2 rounded-full ${source.dot}`} />
                    {t(source.labelKey)}
                  </button>
                ))}
              </div></div>

              {/* 3D Carousel vs Grid Toggle */}
              <div className="space-y-1"><p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">{t('appHome.viewMode')}</p><div className="flex rounded-2xl border border-white/10 bg-white/[0.04] p-1 backdrop-blur-md" role="group" aria-label={t('appHome.viewMode')}>
                <button
                  type="button"
                  onClick={() => requestViewMode('3d')}
                  aria-label={t('appHome.view3dAria')}
                  aria-pressed={songViewMode === '3d'}
                  className={`min-h-11 px-3 py-2 rounded-xl text-xs font-bold transition-all ${
                    songViewMode === '3d'
                      ? 'bg-gradient-to-r from-[#62f5c4] to-teal-400 text-black shadow-md'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Orbit aria-hidden="true" className="mr-1.5 inline-block h-4 w-4 align-[-3px]" />{t('appHome.view3d')}
                </button>
                <button
                  type="button"
                  onClick={() => requestViewMode('grid')}
                  aria-label={t('appHome.viewGridAria')}
                  aria-pressed={songViewMode === 'grid'}
                  className={`min-h-11 px-3 py-2 rounded-xl text-xs font-bold transition-all ${
                    songViewMode === 'grid'
                      ? 'bg-gradient-to-r from-[#62f5c4] to-teal-400 text-black shadow-md'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <LayoutGrid aria-hidden="true" className="mr-1.5 inline-block h-4 w-4 align-[-3px]" />{t('appHome.viewGrid')}
                </button>
              </div></div>

              <form
                onSubmit={event => { event.preventDefault(); submitSearch(); }}
                className="flex min-h-11 min-w-[220px] items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-2.5 text-slate-400 transition focus-within:border-[#62f5c4]/40 focus-within:bg-white/[0.07]"
              >
                <Search aria-hidden="true" className="h-4 w-4 shrink-0" />
                <input
                  value={searchQuery}
                  onChange={event => setSearchQuery(event.target.value)}
                  className="w-full bg-transparent text-xs text-white outline-none placeholder:text-slate-500"
                  placeholder={activeSource === 'spotify' ? t('appHome.spotifySearchPlaceholder') : t('appHome.searchPlaceholder')}
                  aria-label={activeSource === 'spotify' ? t('appHome.spotifySearchAria') : t('appHome.searchAria')}
                />
                {activeSource === 'spotify' && (
                  <span aria-live="polite" className="shrink-0 text-[10px] font-bold text-slate-500">
                    {spotifySearching ? t('appHome.spotifySearching') : null}
                  </span>
                )}
              </form>
            </div>
          </div>

          {activeSource === 'spotify' && !spotifyConnected && (
            <div role="status" className="rounded-2xl border border-[#1ed760]/25 bg-[#1ed760]/10 px-4 py-3 text-[11px] leading-5 text-[#b8ffe2]">
              {t('appHome.spotifySearchNeedsConnection')}
            </div>
          )}

          {activeSource === 'spotify' && (
            <form
              onSubmit={event => { event.preventDefault(); void openPlaylistLink(); }}
              className="rounded-2xl border border-white/10 bg-white/[0.04] p-4"
            >
              <p className="text-sm font-bold text-white">{t('appHome.spotifyLinkTitle')}</p>
              <p className="mt-1 text-[11px] leading-5 text-slate-400">{t('appHome.spotifyLinkHint')}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <input
                  value={playlistLink}
                  onChange={event => { setPlaylistLink(event.target.value); setPlaylistLinkNotice(null); }}
                  spellCheck={false}
                  autoComplete="off"
                  aria-label={t('appHome.spotifyLinkTitle')}
                  placeholder={t('appHome.spotifyLinkPlaceholder')}
                  className="min-w-0 flex-1 rounded-xl border border-white/10 bg-[#111720] px-3 py-2 font-mono text-xs text-white outline-none focus:border-[#62f5c4]"
                />
                <button
                  type="submit"
                  disabled={!playlistLink.trim() || playlistLinkBusy}
                  className="rounded-xl border border-[#62f5c4]/25 bg-[#62f5c4]/10 px-3.5 py-2 text-xs font-bold text-[#b8ffe2] transition hover:bg-[#62f5c4]/20 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {playlistLinkBusy ? t('appHome.spotifyLinkImporting') : t('appHome.spotifyLinkOpen')}
                </button>
              </div>
              {playlistLinkNotice && (
                <p role="status" className={`mt-2 text-[11px] leading-5 ${playlistLinkNotice.tone === 'ok' ? 'text-[#9ff9d7]' : 'text-amber-300'}`}>
                  {playlistLinkNotice.text}
                </p>
              )}
            </form>
          )}

          {activeSource === 'link' && (
            <YouTubeLinkPanel onPlay={playLinkSong} currentSongId={currentSong?.source === 'ytmusic' ? currentSong.id : null} />
          )}

          {activeSource === 'upload' && (
            <UploadMusicPanel onPlay={handlePlaySong} currentSongId={currentSong?.source === 'upload' ? currentSong.id : null} />
          )}

          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold text-slate-300" aria-live="polite">
              {activeSource === 'ytmusic' ? (youtubeConnected ? (selectedPlaylist ? t('appHome.yourPlaylist', { name: selectedPlaylist.name }) : t('appHome.yourYtPlaylists')) : t('appHome.ytDemoSongs')) : activeSource === 'local' ? t('appHome.localDemoTracks') : activeSource === 'link' ? t('appHome.linkTracks') : activeSource === 'upload' ? t('appHome.uploadTracks') : spotifySearchQuery ? t('appHome.spotifySearchResults') : t('appHome.spotifySongs')} <span className="ml-1 text-slate-500">{filteredSongs.length.toString().padStart(2, '0')}</span>
            </p>
            {searchQuery && (
              <button type="button" onClick={() => setSearchQuery('')} aria-label={t('appHome.clearFilterAria')} className="min-h-11 min-w-24 rounded-xl px-3 text-xs font-bold text-slate-400 transition hover:bg-white/[0.05] hover:text-[#62f5c4]">
                {t('appHome.clearFilter')}
              </button>
            )}
          </div>

          {filteredSongs.length > 0 ? (
            songViewMode === '3d' ? (
              <div className="rounded-3xl border border-white/10 bg-white/[0.02] p-4 sm:p-6 backdrop-blur-xl shadow-2xl">
                <Suspense fallback={<CarouselSkeleton />}>
                  <Carousel3D
                    items={filteredSongs}
                    initialFocusedIndex={focusedSongIndex}
                    onFocusedIndexChange={setFocusedSongIndex}
                    onSelect={handlePlaySong}
                  />
                </Suspense>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                {filteredSongs.map(song => (
                  <SongCard
                    key={song.id}
                    song={song}
                    selected={currentSong?.id === song.id}
                    onPlay={() => handlePlaySong(song)}
                  />
                ))}
              </div>
            )
          ) : (
            <div className="rounded-3xl border border-dashed border-white/10 bg-white/[0.025] px-6 py-16 text-center">
              <p className="text-sm font-bold text-slate-300">{activeSource === 'spotify' ? (spotifySearchQuery ? t('appHome.spotifySearchEmpty') : t('appHome.sourceEmpty')) : searchQuery ? t('appHome.noResults') : activeSource === 'local' ? t('appHome.localUnavailable') : activeSource === 'link' ? t('appHome.linkListEmpty') : activeSource === 'upload' ? (uploadsReady ? t('appHome.uploadEmpty') : t('appHome.uploadLoading')) : t('appHome.sourceEmpty')}</p>
              <p className="mt-2 text-xs text-slate-500">{activeSource === 'spotify' ? (spotifySearchQuery ? t('appHome.spotifySearchEmptyHint') : t('appHome.spotifyLinkHint')) : searchQuery ? t('appHome.noResultsHint') : activeSource === 'local' ? t('appHome.localUnavailableHint') : activeSource === 'link' ? t('appHome.linkListEmptyHint') : activeSource === 'upload' ? t('appHome.uploadEmptyHint') : activeSource === 'ytmusic' && youtubeConnected ? (isSyncingLibrary ? t('appHome.syncingHint') : t('appHome.ytEmptyHint')) : t('appHome.connectHint')}</p>
              {youtubeConnected && <button type="button" onClick={() => navigate('/library')} className="mt-4 rounded-xl border border-[#62f5c4]/25 px-4 py-2 text-xs font-bold text-[#b8ffe2] transition hover:bg-[#62f5c4]/10">{t('appHome.goToLibrary')}</button>}
            </div>
          )}
        </section>
      </main>

      <footer className="relative z-10 mx-auto max-w-[1440px] border-t border-white/[0.07] px-5 py-8 sm:px-8 lg:px-12">
        <div className="flex flex-col items-center justify-between gap-4 sm:flex-row">
          <p className="text-[11px] text-slate-500">© {new Date().getFullYear()} Echora · AGPL-3.0 · {t('welcome.footerAttribution')} folia-major</p>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => navigate('/privacy')} className="rounded-full border border-white/10 bg-white/[0.03] px-3.5 py-2 text-[11px] font-bold text-slate-400 transition hover:bg-white/[0.06] hover:text-white">
              {t('footer.privacy')}
            </button>
            <button type="button" onClick={() => navigate('/terms')} className="rounded-full border border-white/10 bg-white/[0.03] px-3.5 py-2 text-[11px] font-bold text-slate-400 transition hover:bg-white/[0.06] hover:text-white">
              {t('footer.terms')}
            </button>
          </div>
        </div>
      </footer>

      {/* Spotify Connect Modal */}
      {showConnectModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xl modal-backdrop-enter" role="dialog" aria-modal="true" aria-labelledby="connect-title" aria-describedby="connect-description">
          <div ref={connectModalRef} tabIndex={-1} className="w-full max-w-md rounded-3xl border border-white/15 bg-[#111720] p-6 shadow-2xl sm:p-8 modal-panel-enter">
            <div className="mb-6 flex items-start justify-between">
              <div>
                <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.2em] text-[#62f5c4]">Music connection</p>
                <h2 id="connect-title" className="font-heading text-2xl font-extrabold text-white">{t('appHome.connectTitle')}</h2>
              </div>
              <button type="button" onClick={() => setShowConnectModal(false)} className="text-slate-400 transition hover:text-white" aria-label={t('appHome.close')}><X aria-hidden="true" className="h-5 w-5" /></button>
            </div>
            <p id="connect-description" className="text-sm leading-6 text-slate-300">{t('appHome.connectDescription')}</p>
            {spotifyError && (
              <p className="mt-4 rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-xs leading-5 text-rose-200">
                {spotifyError}{!spotifyConnected && <><br />{t('appHome.spotifyRedirectHint')}</>}
              </p>
            )}
            {youtubeError && <div role="alert" className="mt-4 rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-xs leading-5 text-rose-200"><YouTubeFailureMessage failure={youtubeError} /></div>}
            {activeSource === 'ytmusic' && youtubeConnected && <div className="mt-4 rounded-xl border border-emerald-400/20 bg-emerald-400/10 p-3 text-xs text-emerald-100"><p className="font-bold">{t('appHome.connectedYt', { name: youtubeProfile?.name || 'YouTube', sync: syncCopy })}</p><p className="mt-1 text-emerald-100/75">{t('appHome.playlistsShared')}</p>{libraryError ? <YouTubeFailureMessage failure={libraryError} compact className="mt-2 text-rose-200" /> : null}<div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={() => void loadSourcePlaylists()} disabled={isSyncingLibrary} className="rounded-lg border border-emerald-200/25 px-3 py-1.5 font-bold transition hover:bg-emerald-300/10 disabled:opacity-60">{isSyncingLibrary ? t('appHome.syncing') : t('appHome.resync')}</button><button type="button" onClick={() => { setShowConnectModal(false); navigate('/library'); }} className="rounded-lg border border-emerald-200/25 px-3 py-1.5 font-bold transition hover:bg-emerald-300/10">{t('appHome.openLibrary')}</button></div></div>}
            <div className="mt-6 grid gap-3 sm:grid-cols-2">
              <div className={`min-h-16 rounded-xl border px-4 py-3 transition ${activeSource === 'ytmusic' ? 'border-[#ff3d57]/60 bg-[#ff3d57]/10' : 'border-white/10 bg-white/[0.03]'}`}>
                <div className="flex items-center justify-between">
                  <span className="block text-sm font-bold text-[#ff7180]">YouTube Music</span>
                  {youtubeConnected && <Check aria-hidden="true" className="h-4 w-4 text-emerald-400" />}
                </div>
                <p className="mt-1 block font-normal text-slate-500">{t('appHome.readPrivatePlaylists')}</p>
                {youtubeConnected ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" onClick={() => { setShowConnectModal(false); navigate('/library'); }} className="rounded-lg border border-emerald-200/25 px-3 py-1.5 font-bold text-emerald-100 transition hover:bg-emerald-300/10">{t('appHome.openLibrary')}</button>
                    <button type="button" onClick={() => void switchYouTubeAccount()} className="rounded-lg border border-[#ff7180]/35 bg-[#ff3d57]/10 px-3 py-1.5 font-bold text-[#ffb0b8] transition hover:bg-[#ff3d57]/20">{t('appHome.switchAccount')}</button>
                    <button type="button" onClick={() => { disconnectYouTube(); }} className="rounded-lg border border-rose-400/25 px-3 py-1.5 font-bold text-rose-200 transition hover:bg-rose-400/10">{t('appHome.signOutYouTube')}</button>
                  </div>
                ) : (
                  <button type="button" onClick={() => void connectYouTube()} className="mt-3 w-full rounded-lg bg-[#ff3d57] px-4 py-2 text-xs font-extrabold text-white transition hover:brightness-110 active:scale-95">{t('appHome.signInYouTube')}</button>
                )}
              </div>

              <div className={`min-h-16 rounded-xl border px-4 py-3 transition ${activeSource === 'spotify' ? 'border-[#1ed760]/60 bg-[#1ed760]/10' : 'border-white/10 bg-white/[0.03]'}`}>
                <div className="flex items-center justify-between">
                  <span className="block text-sm font-bold text-[#1ed760]">Spotify</span>
                  {spotifyConnected && <Check aria-hidden="true" className="h-4 w-4 text-emerald-400" />}
                </div>
                <p className="mt-1 block font-normal text-slate-500">{t('appHome.syncSpotify')}</p>
                {spotifyConnected ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" onClick={() => { setShowConnectModal(false); navigate('/library'); }} className="rounded-lg border border-emerald-200/25 px-3 py-1.5 font-bold text-emerald-100 transition hover:bg-emerald-300/10">{t('appHome.openLibrary')}</button>
                    <button type="button" onClick={() => { disconnectSpotify(); }} className="rounded-lg border border-rose-400/25 px-3 py-1.5 font-bold text-rose-200 transition hover:bg-rose-400/10">{t('appHome.disconnect')}</button>
                  </div>
                ) : spotifyAvailable ? (
                  <button type="button" onClick={() => { changeSource('spotify'); void connectSpotify(); }} className="mt-3 w-full rounded-lg bg-[#1ed760] px-4 py-2 text-xs font-extrabold text-black transition hover:brightness-110 active:scale-95">{t('appHome.signInSpotify')}</button>
                ) : (
                  // Inline setup: one dialog, one flow - no trip to the Settings page in between.
                  <div className="mt-3 space-y-2.5">
                    <div>
                      <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500">{t('appHome.spotifyClientIdLabel')}</label>
                      <input
                        value={spotifyDraft}
                        onChange={event => { setSpotifyDraft(event.target.value); setSpotifyDraftNotice(''); }}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder={t('appHome.spotifyClientIdPlaceholder')}
                        className="w-full rounded-lg border border-white/10 bg-[#111720] px-3 py-2 font-mono text-xs text-white outline-none focus:border-[#1ed760]/50"
                      />
                      <p className="mt-1 text-[10px] leading-4 text-slate-500">{t('appHome.spotifyClientIdHint')}</p>
                      {spotifyDraftNotice === 'invalid' && <p className="mt-1 text-[10px] font-bold text-rose-300">{t('appHome.spotifyClientIdInvalid')}</p>}
                      {spotifyDraftNotice === 'saved' && <p className="mt-1 text-[10px] font-bold text-[#9ff9d7]">{t('appHome.spotifyClientIdSaved')}</p>}
                    </div>
                    <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noreferrer" className="inline-block text-[11px] font-bold text-[#1ed760] underline-offset-2 hover:underline">{t('appHome.spotifyDashboardLink')}</a>
                    <div className="flex items-center gap-2">
                      <code className="min-w-0 flex-1 truncate rounded-md border border-white/10 bg-black/30 px-2 py-1 text-[10px] text-slate-400">{spotifyRedirectUri}</code>
                      <button type="button" onClick={() => void copySpotifyRedirect()} className="shrink-0 rounded-md border border-white/10 px-2 py-1 text-[10px] font-bold text-slate-300 transition hover:bg-white/[0.06]">{spotifyRedirectCopied ? t('appHome.copied') : t('appHome.copy')}</button>
                    </div>
                    <button type="button" onClick={() => { saveSpotifyClientId(); if (useSpotifyCredentialStore.getState().clientId) void connectSpotify(); }} className="w-full rounded-lg bg-[#1ed760] px-4 py-2 text-xs font-extrabold text-black transition hover:brightness-110 active:scale-95">{t('appHome.spotifySaveAndConnect')}</button>
                  </div>
                )}
              </div>
            </div>

            {/* Continuous next step: once either source is connected, the dialog's closing move is
                the listener's own library, not "later". */}
            {(youtubeConnected || spotifyConnected) && (
              <div className="mt-5 rounded-2xl border border-emerald-400/20 bg-emerald-400/10 p-3">
                <p className="text-[11px] font-bold text-emerald-100">{t('appHome.connectedReady')}</p>
                <div className="mt-2 flex flex-wrap justify-end gap-2">
                  <button type="button" onClick={() => { setShowConnectModal(false); navigate('/library'); }} className="rounded-xl bg-emerald-400 px-4 py-2 text-xs font-extrabold text-black transition hover:brightness-110 active:scale-95">{t('appHome.openLibrary')}</button>
                </div>
              </div>
            )}

            <div className="mt-6 flex justify-end">
              <button type="button" onClick={() => setShowConnectModal(false)} className="rounded-xl px-4 py-2.5 text-xs font-bold text-slate-400 transition hover:bg-white/5 hover:text-white">{t('appHome.later')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SongCard({ song, selected, onPlay }: { song: Song; selected: boolean; onPlay: () => void }) {
  const { t } = useTranslation();
  const artist = typeof song.artists[0] === 'string' ? song.artists[0] : song.artists[0]?.name || t('appHome.unknownArtist');
  return (
    <button type="button" onClick={onPlay} aria-label={t('appHome.playAria', { title: song.title, artist })} aria-current={selected ? 'true' : undefined} className={`group block min-w-0 rounded-3xl text-left outline-none transition-transform duration-200 focus-visible:ring-2 focus-visible:ring-[#62f5c4] focus-visible:ring-offset-2 focus-visible:ring-offset-[#07090e] active:scale-[0.98] ${selected ? 'ring-2 ring-[#62f5c4]/70' : ''}`}>
      <div className={`relative aspect-square overflow-hidden rounded-3xl border bg-white/[0.055] shadow-xl transition-all duration-300 group-hover:-translate-y-1 group-hover:shadow-[0_18px_45px_rgba(0,0,0,0.35)] ${selected ? 'border-[#62f5c4]/55' : 'border-white/[0.15] group-hover:border-[#62f5c4]/45'}`}>
        <CoverImage src={song.coverUrl} alt={t('appHome.coverAlt', { title: song.title })} loading="lazy" wrapperClassName="h-full w-full" className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105" />
        <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-transparent to-black/10 opacity-70" />
        <span className="absolute left-3 top-3 rounded-full border border-white/15 bg-black/35 px-2 py-1 text-[8px] font-bold uppercase tracking-wider text-white backdrop-blur-md">
          {song.source === 'ytmusic' && typeof song.artists[0] === 'object' && song.artists[0]?.id === YOUTUBE_LINK_ARTIST_ID ? t('appHome.linkBadge') : song.source === 'ytmusic' ? 'YT MUSIC' : song.source === 'local' ? t('appHome.localBadge') : song.source === 'upload' ? t('appHome.uploadBadge') : 'SPOTIFY'}
        </span>
        <span className="absolute bottom-3 right-3 flex h-9 w-9 items-center justify-center rounded-full bg-[#62f5c4] text-black opacity-95 shadow-lg transition-all duration-300 sm:h-10 sm:w-10 sm:translate-y-2 sm:opacity-0 sm:group-hover:translate-y-0 sm:group-hover:opacity-100">
          <Play aria-hidden="true" className="h-4 w-4" fill="currentColor" />
        </span>
      </div>
      <div className="mt-2.5 min-w-0 px-1">
        <p className="truncate text-[13px] font-extrabold text-white transition-colors group-hover:text-[#62f5c4] sm:text-sm">{song.title}</p>
        <p className="mt-1 truncate text-xs text-slate-400">{artist}</p>
      </div>
    </button>
  );
}
