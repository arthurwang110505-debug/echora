import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { searchLrcLib, type Line, type Song } from '@echora/core';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight, Minimize2, Sparkles } from 'lucide-react';
import { usePlayer } from '../contexts/PlayerContext';
import { useTheme } from '../contexts/ThemeProvider';
import YouTubePlayer from '../components/YouTubePlayer';
import { useSpotifyCredentialStore } from '../store/spotifyCredentialStore';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useScreenWakeLock } from '../hooks/useScreenWakeLock';
import LyriclessSoundscapeStage from '../components/LyriclessSoundscapeStage';
import { shouldShowLyriclessSoundscape } from '../playback/stageFallback';
import { CoverImage, PanelSkeleton, PlayerSkeleton, StageSkeleton } from '../components/LoadingSkeletons';
import { adjustLyricsOffset, getActiveLyricIndex, LYRICS_OFFSET_STEP_SECONDS, offsetForLineStart } from '../utils/lyrics/activeLine';
import { lazyWithRetry } from '../utils/recovery';
import { pickAutoVisualizerMode, resolveStageAudioBands, visualizerEnergy } from '../playback/audioBands';
import { useObsStagePublisher } from '../obs/useObsStagePublisher';
import { useLineSplitPreview, useLyricSegmentation, useSegmentedLyrics } from '../hooks/useLyricSegmentation';
import { sampleLocalAudioBands } from '../playback/localAudioAnalyser';
import { readSourceStageClock } from '../playback/stageClock';
import { useStageMotionTime } from '../playback/useStageMotionTime';
import LyricsIsland from '../original-folia-visualizers/island/LyricsIsland';
import { toOriginalTheme } from '../original-folia-visualizers/themeAdapter';
import { VOLUME_STEP } from '../playback/volumeState';
import { isYouTubeVideo } from '../utils/youtubePlayback';
import { isYouTubeLinkPlaceholderTitle } from '../utils/youtubeLinks';
import { songOffsetKey, useStageStore } from '../store/stageStore';
import { lyricsOriginLabel } from '../playback/lyricsImport';
import PlayerHeader from '../components/player/PlayerHeader';
import QueueDrawer from '../components/player/QueueDrawer';
import TransportBar from '../components/player/TransportBar';
import ImmersiveChrome from '../components/player/ImmersiveChrome';
import ConnectModal from '../components/player/ConnectModal';
import UnifiedPanel, { type PanelTab } from '../components/player/panel/UnifiedPanel';
import PanelToggle from '../components/player/panel/PanelToggle';
import CommandPalette from '../components/player/CommandPalette';
import { buildPlayerCommands } from '../components/player/playerCommands';
import { moveSongToEnd, moveSongToNext, removeSongAt, shuffleQueue } from '../components/player/panel/queueMutations';
import { BACKGROUND_OPTIONS, VISUALIZER_OPTIONS, stepOption } from '../components/player/panel/stageOptions';
import { useAiThemeGeneration } from '../hooks/useAiThemeGeneration';
import { usePlayerShortcuts } from '../hooks/usePlayerShortcuts';
import { isFileAudioSource } from '../utils/sourceState';


const EMPTY_STAGE_LINES: Line[] = [];
const OriginalFoliaVisualizerStage = lazyWithRetry(
  () => import('../components/OriginalFoliaVisualizerStage'),
  'stage-visualizer',
);
const OriginalFoliaTuningPanel = lazyWithRetry(
  () => import('../components/OriginalFoliaTuningPanel'),
  'stage-tuning-panel',
);

export default function Player() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const {
    currentSong,
    currentLyrics,
    fetchLyrics,
    isPlaying,
    currentTime,
    duration,
    playPause,
    pause,
    next,
    prev,
    seek,
    displayMode,
    setDisplayMode,
    activeSource,
    setActiveSource,
    spotifyConnected,
    spotifyError,
    connectSpotify,
    disconnectSpotify,
    userPlaylists,
    playlist,
    play,
    loadSpotifyPlaylist,
    youtubeConnected,
    youtubeError,
    youtubeConnectionState,
    connectYouTube,
    switchYouTubeAccount,
    disconnectYouTube,
    loadYouTubePlaylist,
    isChangingTrack,
    isLoadingLyrics,
    lyricsStatus,
    playbackState,
    localError,
    importLyricsText,
    applyLrcLibTrack,
    rematchLyrics,
    nudgeVolume,
    toggleMute,
    loopMode,
    setLoopMode,
    setQueue,
    currentIndex,
    favoriteSongs,
    toggleFavoriteSong,
    recentSongs,
    youtubeProfile,
  } = usePlayer();
  const { currentTheme, activeTheme, toggleTheme, setTheme } = useTheme();
  const aiTheme = useAiThemeGeneration();

  const activeVisualizer = useStageStore(state => state.activeVisualizer);
  const setActiveVisualizer = useStageStore(state => state.setActiveVisualizer);
  const autoVisualizer = useStageStore(state => state.autoVisualizer);
  const setAutoVisualizer = useStageStore(state => state.setAutoVisualizer);
  const backgroundMode = useStageStore(state => state.backgroundMode);
  const setBackgroundMode = useStageStore(state => state.setBackgroundMode);
  const latentColor = useStageStore(state => state.latentColor);
  const setLatentColor = useStageStore(state => state.setLatentColor);
  const visualizerTunings = useStageStore(state => state.visualizerTunings);
  const setVisualizerTunings = useStageStore(state => state.setVisualizerTunings);
  const lyricsOffsets = useStageStore(state => state.lyricsOffsets);
  const setStoredLyricsOffset = useStageStore(state => state.setLyricsOffset);
  const transparentBackground = useStageStore(state => state.transparentBackground);
  const setTransparentBackground = useStageStore(state => state.setTransparentBackground);
  const lyricsIsland = useStageStore(state => state.lyricsIsland);
  const setLyricsIsland = useStageStore(state => state.setLyricsIsland);
  const [showConnectModal, setShowConnectModal] = useState(false);
  const [showPlaylistDrawer, setShowPlaylistDrawer] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 768);
  const connectModalRef = useRef<HTMLDivElement>(null);
  const closeConnectModal = useCallback(() => setShowConnectModal(false), []);
  useDialogFocus(showConnectModal, connectModalRef, closeConnectModal);
  const [isSeeking, setIsSeeking] = useState(false);
  const [seekPreviewTime, setSeekPreviewTime] = useState<number | null>(null);
  const [showTuning, setShowTuning] = useState(false);
  // 播放頁面 chrome: the floating control panel, which tab is open, the H-key hide switch,
  // the command palette, and the quick theme editor.
  const [isPanelOpen, setIsPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<PanelTab>('cover');
  const [isChromeHidden, setIsChromeHidden] = useState(false);
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const [isThemeQuickEditorOpen, setIsThemeQuickEditorOpen] = useState(false);
  const stageRootRef = useRef<HTMLDivElement>(null);

  // The stage is meant to be watched hands-off for a whole song, so the screen must not dim
  // underneath it. Held only on the stage while playing: on the normal player page the user is
  // interacting, and keeping the display awake there would just drain the battery.
  useScreenWakeLock({ enabled: displayMode === 'stage' && isPlaying });
  const spotifyAvailable = useSpotifyCredentialStore((state) => Boolean(state.clientId));
  const demoMode = location.state?.demo === true || new URLSearchParams(location.search).get('demo') === '1';
  const isYouTubeVideoMode = isYouTubeVideo(currentSong);
  const [hasHydrated, setHasHydrated] = useState(false);

  // The `?youtube=error` branch that used to open the connect modal here is gone with the redirect
  // flow. A failed connect now resolves inside `connectYouTube`, which is where the error is shown.

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setHasHydrated(true));
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    // Snapshots intentionally omit lyric payloads; recover them after the route
    // hydrates so a direct /player visit never falls into the lyricless stage.
    if (!hasHydrated || !currentSong || currentLyrics || isLoadingLyrics) return;
    if (isYouTubeVideo(currentSong)) return;
    void fetchLyrics(currentSong);
  }, [currentSong, currentLyrics, fetchLyrics, hasHydrated, isLoadingLyrics]);

  useEffect(() => {
    if (isYouTubeVideoMode && displayMode === 'stage') setDisplayMode('full');
  }, [displayMode, isYouTubeVideoMode, setDisplayMode]);

  const handlePlayPause = () => {
    // Playback must not reset a user-selected Folia renderer. YouTube transport
    // state and visualizer state are independent; only an explicit fallback action
    // may change the active mode.
    if (isPlaying) pause();
    else playPause();
  };

  const enterImmersiveStage = async () => {
    setDisplayMode('stage');
    const element = stageRootRef.current;
    if (element && document.fullscreenElement !== element) {
      try { await element.requestFullscreen(); } catch { /* iOS Safari may reject programmatic fullscreen. */ }
    }
    try {
      const orientation = screen.orientation as ScreenOrientation & { lock?: (orientation: string) => Promise<void> };
      await orientation.lock?.('landscape');
    } catch { /* orientation lock is unavailable on some mobile browsers. */ }
  };

  const leaveImmersiveStage = async () => {
    setDisplayMode('full');
    setShowTuning(false);
    if (document.fullscreenElement) {
      try { await document.exitFullscreen(); } catch { /* browser already exited fullscreen */ }
    }
  };

  useEffect(() => {
    if (!autoVisualizer) return;
    const timer = window.setInterval(() => {
      if (!isPlaying) return;
      const bands = resolveStageAudioBands({
        isPlaying,
        displayedTime: currentTime,
        liveBands: sampleLocalAudioBands(true),
      });
      const nextMode = pickAutoVisualizerMode(visualizerEnergy(bands));
      if (useStageStore.getState().activeVisualizer !== nextMode) setActiveVisualizer(nextMode);
    }, 500);
    return () => window.clearInterval(timer);
  }, [autoVisualizer, currentTime, isPlaying]);

  useEffect(() => {
    const onFullscreenChange = () => {
      if (!document.fullscreenElement && displayMode === 'stage') setDisplayMode('full');
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, [displayMode, setDisplayMode]);


  // ---- Panel / palette / shortcut actions -------------------------------------------
  // Everything the 播放頁面 chrome can do lives here, so the keyboard contract and the
  // command palette drive exactly the same handlers the buttons do.

  const shortcutClockTime = (isSeeking && seekPreviewTime !== null) ? seekPreviewTime : currentTime;

  const seekBy = (deltaSeconds: number) => {
    const target = Math.min(Math.max(shortcutClockTime + deltaSeconds, 0), duration || 0);
    seek(target);
  };

  const cycleLoopMode = () => {
    setLoopMode(loopMode === 'off' ? 'list' : loopMode === 'list' ? 'single' : 'off');
  };

  const toggleFullscreenStage = () => {
    if (displayMode === 'stage') void leaveImmersiveStage();
    else void enterImmersiveStage();
  };

  const cycleVisualizer = () => {
    setAutoVisualizer(false);
    setActiveVisualizer(stepOption(VISUALIZER_OPTIONS, activeVisualizer, 1));
  };

  const cycleBackground = () => setBackgroundMode(stepOption(BACKGROUND_OPTIONS, backgroundMode, 1));

  const isCurrentSongLiked = Boolean(
    currentSong && favoriteSongs.some(item => item.source === currentSong.source && item.id === currentSong.id),
  );

  const toggleCurrentSongLike = () => {
    if (currentSong) toggleFavoriteSong(currentSong);
  };

  const applyQueueEdit = (edit: { playlist: Song[]; currentIndex: number; changed: boolean }) => {
    if (!edit.changed) return;
    setQueue(edit.playlist, edit.currentIndex);
  };

  const nudgeLyricsOffset = (deltaSeconds: number) => {
    if (!currentSong) return;
    const key = songOffsetKey(currentSong);
    setStoredLyricsOffset(key, adjustLyricsOffset(lyricsOffsets[key] || 0, deltaSeconds));
  };

  const shortcutHandlers = useMemo(() => ({
    playPause: handlePlayPause,
    next,
    prev,
    seekBackward: () => seekBy(-5),
    seekForward: () => seekBy(5),
    volumeUp: () => nudgeVolume(VOLUME_STEP),
    volumeDown: () => nudgeVolume(-VOLUME_STEP),
    toggleMute,
    togglePanel: () => setIsPanelOpen(value => !value),
    toggleChrome: () => setIsChromeHidden(value => !value),
    toggleFullscreen: toggleFullscreenStage,
    openCommandPalette: () => setIsPaletteOpen(true),
  }), [
    handlePlayPause, next, prev, shortcutClockTime, duration, nudgeVolume, toggleMute, displayMode,
  ]);

  // Space / Ctrl+← → / Ctrl+→ ← / ← → / P / H / F11 / Ctrl+K, per the guide's shortcut table.
  usePlayerShortcuts(shortcutHandlers);

  const paletteCommands = useMemo(() => buildPlayerCommands({
    t,
    isPlaying,
    isInStage: displayMode === 'stage',
    isPanelOpen,
    isDaylight: activeTheme === 'light',
    onPlayPause: handlePlayPause,
    onNext: next,
    onPrev: prev,
    onSeekBy: seekBy,
    onVolumeUp: () => nudgeVolume(VOLUME_STEP),
    onVolumeDown: () => nudgeVolume(-VOLUME_STEP),
    onToggleMute: toggleMute,
    onToggleLoop: cycleLoopMode,
    onTogglePanel: () => setIsPanelOpen(value => !value),
    onToggleFullscreen: toggleFullscreenStage,
    onToggleTheme: toggleTheme,
    onGenerateAiTheme: aiTheme.generate,
    onShuffleQueue: () => applyQueueEdit(shuffleQueue(playlist, currentIndex)),
    onCycleVisualizer: cycleVisualizer,
    onCycleBackground: cycleBackground,
    onNudgeLyricsEarlier: () => nudgeLyricsOffset(-LYRICS_OFFSET_STEP_SECONDS),
    onNudgeLyricsLater: () => nudgeLyricsOffset(LYRICS_OFFSET_STEP_SECONDS),
    onOpenSettings: () => navigate('/settings'),
    onOpenLibrary: () => navigate('/library'),
    onOpenHome: () => navigate('/app'),
  }), [t, isPlaying, displayMode, isPanelOpen, activeTheme, playlist, currentIndex, aiTheme]);

  const lyricsOffsetSeconds = lyricsOffsets[songOffsetKey(currentSong)] || 0;


  useEffect(() => {
    if (displayMode !== 'stage' && !showPlaylistDrawer) return;
    const onPopState = () => {
      if (displayMode === 'stage') void leaveImmersiveStage();
      else setShowPlaylistDrawer(false);
    };
    window.history.pushState({ echoraOverlay: true }, '');
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [displayMode, showPlaylistDrawer]);


  // Word segmentation: the saved split (AI or hand-edited) baked onto the lines it still matches.
  // One memo here feeds every visualizer and the overlay, which is why the override is applied at
  // this level rather than inside each mode.
  const segmentedLyrics = useSegmentedLyrics();
  // A shared empty list, not a fresh `[]` per render: the stage memoises on this identity.
  const stageLines = segmentedLyrics?.lines || EMPTY_STAGE_LINES;
  // Same adapter the stage uses; the island renders under the visualizer graph's Theme contract.
  // Keyed on the theme: a theme switch has to reach the overlay too.
  const islandTheme = useMemo(() => toOriginalTheme(currentTheme), [currentTheme]);
  const segmentation = useLyricSegmentation();

  // Use the same offset-aware clock for the player chrome and every visualizer mode.
  const activeLineIndex = useMemo(() => {
    const playbackTime = (isSeeking && seekPreviewTime !== null) ? seekPreviewTime : currentTime;
    return getActiveLyricIndex({
      lines: stageLines,
      currentTimeSeconds: playbackTime,
      durationSeconds: duration,
      offsetSeconds: lyricsOffsetSeconds,
    });
  }, [stageLines, currentTime, isSeeking, seekPreviewTime, duration, lyricsOffsetSeconds]);

  const activeStageLine = activeLineIndex >= 0 ? stageLines[activeLineIndex] ?? null : null;
  const activeLineSplit = useLineSplitPreview(activeStageLine);

  if (!currentSong && !hasHydrated) {
    return <PlayerSkeleton />;
  }

  const lyricsOffsetLabel = lyricsOffsetSeconds === 0
    ? t('player.synced')
    : `${lyricsOffsetSeconds > 0 ? '+' : ''}${t('player.seconds', { value: lyricsOffsetSeconds.toFixed(2) })}`;
  const offsetKey = songOffsetKey(currentSong);
  const adjustStageLyricsOffset = (deltaSeconds: number) => {
    setStoredLyricsOffset(offsetKey, adjustLyricsOffset(lyricsOffsetSeconds, deltaSeconds));
  };
  const resetStageLyricsOffset = () => setStoredLyricsOffset(offsetKey, 0);
  // Shift-click a lyric line: that line is the one that should be under the playhead, so the
  // offset that makes it true is `line − now`. Reuses the same per-song memory the arrows write.
  const resyncLyricLine = (lineStartSeconds: number) => {
    if (!offsetKey) return;
    // Where the playhead is *now*: the seek preview while a drag is in flight, otherwise the
    // clock. Same rule the stage uses, so the correction matches what the user is looking at.
    const now = (isSeeking && seekPreviewTime !== null) ? seekPreviewTime : currentTime;
    setStoredLyricsOffset(offsetKey, offsetForLineStart(lineStartSeconds, now));
  };

  if (!currentSong) {
    return (
      <div className="flex flex-col items-center justify-center h-screen bg-[#07090e] text-white gap-5 p-6 selection:bg-[#62f5c4] selection:text-black">
        <div className="w-20 h-20 rounded-3xl bg-[#62f5c4]/10 border border-[#62f5c4]/30 flex items-center justify-center text-4xl shadow-[0_0_30px_rgba(98,245,196,0.2)] animate-pulse">
          <Sparkles aria-hidden="true" className="h-9 w-9 text-[#62f5c4]" />
        </div>
        <div className="text-center space-y-1">
          <h2 className="text-2xl font-bold font-heading text-white">{t('player.noSongTitle')}</h2>
          <p className="text-sm text-slate-400">{t('player.noSongHint')}</p>
        </div>
        <div className="mt-2 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => navigate('/app')}
            className="px-7 py-3.5 rounded-2xl bg-gradient-to-r from-[#62f5c4] via-teal-300 to-emerald-400 text-black font-extrabold text-sm shadow-[0_10px_30px_rgba(98,245,196,0.25)] hover:brightness-110 btn-spring"
          >
            {t('player.backToExplore')} <ArrowRight aria-hidden="true" className="ml-1.5 inline-block h-4 w-4 align-[-3px]" />
          </button>
          <button
            type="button"
            onClick={() => navigate('/library')}
            className="rounded-2xl border border-white/15 bg-white/[0.06] px-6 py-3.5 text-sm font-bold text-white transition hover:bg-white/[0.12]"
          >
            {t('player.goToLibrary')}
          </button>
        </div>
      </div>
    );
  }

  const currentSongArtistName = typeof currentSong.artists[0] === 'string'
    ? currentSong.artists[0]
    : currentSong.artists[0]?.name || '';
  const activeArtist = currentSongArtistName || t('player.unknownArtist');

  const displayedTime = (isSeeking && seekPreviewTime !== null) ? seekPreviewTime : currentTime;
  const displayedLyricsTime = Math.max(0, displayedTime + lyricsOffsetSeconds);

  // The 60 Hz clock for the stage, when a local `<audio>` element is driving playback.
  //
  // `displayedLyricsTime` above is rebuilt by React on every store write, and for local playback
  // those writes ride `<audio>`'s `timeupdate` at ~4x/s - so a stage fed only the prop advances
  // every glyph animation in 250 ms steps while drawing at 60 fps. This reader asks the element
  // for its own position each frame instead (playback/playbackClock.ts).
  //
  // What it has to get right, after the offset regression this was written to fix:
  //   * it answers null for a source with no element of ours (YouTube, Spotify), so the stage
  //     keeps using the prop there;
  //   * it applies the lyrics offset and honours a scrub preview, so this stays the ONE place
  //     that decides what time the stage is showing - the stage itself must not learn about
  //     offsets, or the two paths would disagree mid-drag.
  const seekPreviewRef = useRef<{ active: boolean; time: number | null }>({ active: false, time: null });
  seekPreviewRef.current = { active: isSeeking, time: seekPreviewTime };
  const lyricsOffsetRef = useRef(lyricsOffsetSeconds);
  lyricsOffsetRef.current = lyricsOffsetSeconds;
  const songSourceRef = useRef(currentSong.source);
  songSourceRef.current = currentSong.source;
  const stageClockProvider = useCallback(() => {
    const preview = seekPreviewRef.current;
    if (preview.active && preview.time !== null) return Math.max(0, preview.time + lyricsOffsetRef.current);
    // Local playback reads its own element at 60 Hz; YouTube answers from the extrapolated clock,
    // which is continuous between the samples the player can take. Picked by the song's source,
    // not by "whichever answers first": the app-wide <audio> element always answers, with 0 for a
    // YouTube song, which froze the stage (playback/stageClock.ts). Neither reading includes the
    // lyrics offset - this is the single place that adds it.
    const reading = readSourceStageClock(songSourceRef.current);
    return reading === null ? null : Math.max(0, reading + lyricsOffsetRef.current);
  }, []);

  // The overlay's clock. Same provider the stage draws against, so the island and the stage can
  // never disagree about which line is current - including the extrapolated YouTube clock and the
  // per-song offset, both of which live inside that provider.
  const islandTime = useStageMotionTime({
    provider: stageClockProvider,
    fallbackSeconds: displayedLyricsTime,
    isPlaying,
  });

  // Publish the live stage for an OBS overlay / captured window. Off unless enabled in Settings;
  // `displayedLyricsTime` already has the lyrics offset applied, so the overlay is told offset 0.
  const { publishing: obsStagePublishing } = useObsStagePublisher({
    visualizerMode: activeVisualizer,
    backgroundMode,
    latentColor,
    visualizerTunings,
    theme: currentTheme,
    lyrics: stageLines,
    song: currentSong ? {
      title: currentSong.title,
      artist: activeArtist,
      album: currentSong.album?.name,
      coverUrl: currentSong.coverUrl,
      duration,
    } : null,
    currentTime: displayedLyricsTime,
    playing: isPlaying,
    duration,
  });
  const queueSources = Array.from(new Set(playlist.map(song => song.source)));
  const queueLabel = queueSources.length > 1 ? t('player.queueMixed') : queueSources[0] === 'ytmusic' ? t('player.queueYt') : queueSources[0] === 'spotify' ? t('player.queueSpotify') : queueSources[0] === 'local' ? t('player.queueLocal') : queueSources[0] === 'upload' ? t('player.queueUpload') : t('player.queueCurrent');
  // Without lyrics the stage is swapped wholesale for the soundscape - cover art, particles,
  // waveform - which means the selected visualizer never mounts at all. That is fine for the scene
  // directors, which would have nothing to draw, but the island is a *readout*: it can say why it
  // is empty, and that sentence is more useful than another picture of the album cover. So it is
  // exempt, and picking Island on a lyric-less song explains itself instead of silently vanishing.
  const showLyriclessSoundscape = shouldShowLyriclessSoundscape({
    isLoadingLyrics,
    lineCount: currentLyrics?.lines?.length ?? 0,
    visualizerMode: activeVisualizer,
  });
  const lyricsStageStatus = (() => {
    if (isLoadingLyrics || lyricsStatus === 'loading') return { title: t('player.loadingLyrics'), copy: t('player.loadingLyricsHint') };
    if (currentSong.source === 'ytmusic' && !isPlaying && !youtubeError) return { title: playbackState === 'buffering' || playbackState === 'loading' ? t('player.ytPreparing') : t('player.ytWaiting'), copy: t('player.ytWaitingHint') };
    if (currentSong.source === 'local' && !isPlaying && playbackState === 'loading') return { title: t('player.localReady'), copy: t('player.localReadyHint') };
    if (currentSong.source === 'upload' && !isPlaying && playbackState === 'loading' && !localError) return { title: t('player.uploadReady'), copy: t('player.uploadReadyHint') };
    if (currentLyrics?.lines?.length) {
      const origin = lyricsOriginLabel(currentLyrics.origin);
      const title = currentLyrics.origin === 'upload' ? t('player.lyricsUploaded') : currentLyrics.origin === 'demo-transcript' ? t('player.lyricsTranscript') : t('player.lyricsAvailable');
      return { title, copy: origin ? t('player.lyricsOriginHint', { origin }) : t('player.lyricsOffsetHint') };
    }
    if (localError) return { title: t('player.localPlaybackError'), copy: localError };
    if (currentSong.source === 'ytmusic' && isYouTubeLinkPlaceholderTitle(currentSong.title)) return { title: t('player.lyricsUntitledYt'), copy: t('player.lyricsUntitledYtHint') };
    return { title: lyricsStatus === 'instrumental' ? t('player.instrumental') : lyricsStatus === 'error' ? t('player.lyricsError') : t('player.noSyncedLyrics'), copy: lyricsStatus === 'error' ? t('player.lyricsErrorHint') : currentSong.source === 'local' ? t('player.localNoLyricsHint') : currentSong.source === 'upload' ? t('player.uploadNoLyricsHint') : t('player.noLyricsHint') };
  })();

  return (
    <div
      ref={stageRootRef}
      className={`echora-immersive-stage relative flex h-screen w-full select-none flex-col overflow-hidden font-sans transition-colors duration-700 ${isYouTubeVideoMode ? 'bg-[#07090e]' : 'ambient-grain'}`}
      style={{ backgroundColor: isYouTubeVideoMode ? '#07090e' : (currentTheme.backgroundColor || '#07090e') }}
    >
      {/* Dynamic Music-Reactive Blurred Backdrop with 800ms Crossfade */}
      {!isYouTubeVideoMode && !transparentBackground && <div
        className={`absolute inset-0 z-0 overflow-hidden pointer-events-none transition-all duration-700 ${
          isChangingTrack ? 'opacity-30 scale-105 blur-2xl' : 'opacity-100 scale-100'
        }`}
      >
        {/* Background Artwork Field */}
        <div
          className="absolute inset-0 bg-cover bg-center filter blur-[90px] opacity-25 scale-125 transition-all duration-700"
          style={{ backgroundImage: `url(${currentSong.coverUrl})` }}
        />

        {/* Ambient Floating Glow Blobs (Pauses smoothly when playback paused) */}
        <div className={`absolute inset-0 opacity-40 blur-3xl ${!isPlaying ? 'paused-motion' : ''}`}>
          <div
            className="absolute -top-40 -left-40 w-[40rem] h-[40rem] rounded-full animate-blob-1"
            style={{ background: currentTheme.accentColor || '#62f5c4' }}
          />
          <div
            className="absolute -bottom-40 -right-40 w-[40rem] h-[40rem] rounded-full animate-blob-2"
            style={{ background: currentTheme.primaryColor || '#6366f1' }}
          />
        </div>
      </div>}

      {displayMode !== 'stage' && (
        <PlayerHeader
          showPlaylistDrawer={showPlaylistDrawer}
          activeSource={activeSource}
          spotifyConnected={spotifyConnected}
          youtubeConnected={youtubeConnected}
          onBack={() => navigate('/app')}
          onOpenConnect={() => setShowConnectModal(true)}
          onTogglePlaylist={() => setShowPlaylistDrawer(!showPlaylistDrawer)}
        />
      )}

      {/* A Spotify failure that belongs to the library rather than to a connection attempt: since
          February 2026 the Web API only serves a playlist's contents to its owner, so opening
          someone else's playlist leaves the queue empty. The connect modal is closed by then, so
          the reason has to be visible here or not at all. */}
      {spotifyError && !showConnectModal && (
        <div role="status" className="relative z-30 mx-4 mt-3 rounded-2xl border border-amber-300/25 bg-amber-300/10 px-4 py-2.5 text-[11px] leading-5 text-amber-100 sm:mx-6">
          {spotifyError}
        </div>
      )}

      {/* Main Content Area */}
      <div className="relative z-30 flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {displayMode === 'full' && showPlaylistDrawer && (
          <QueueDrawer
            playlist={playlist}
            queueLabel={queueLabel}
            currentSong={currentSong}
            isPlaying={isPlaying}
            userPlaylists={userPlaylists}
            activeSource={activeSource}
            spotifyAvailable={spotifyAvailable}
            onClose={() => setShowPlaylistDrawer(false)}
            onPlaySong={(song) => { play(song, playlist); setShowPlaylistDrawer(false); }}
            onSetActiveSource={setActiveSource}
            onLoadPlaylist={(pl) => { pl.source === 'spotify' ? void loadSpotifyPlaylist(pl.id) : void loadYouTubePlaylist(pl.id); setShowPlaylistDrawer(false); }}
          />
        )}

        {/* Center Hero Stage View */}
        <main className={`min-h-0 min-w-0 flex-1 flex flex-col justify-between overflow-hidden relative z-10 ${displayMode === 'stage' ? 'p-0' : 'p-4 sm:p-6 md:p-8'}`}>
          {/* Track Header Card — not rendered in immersive mode so it cannot become a hidden tab stop. */}
          {displayMode !== 'stage' && <div className="flex items-center gap-4 sm:gap-5 z-10 glass-card p-3.5 sm:p-4 rounded-3xl border border-white/10 w-fit backdrop-blur-2xl shadow-xl transition-all">
            <div className="relative">
              <CoverImage
                src={currentSong.coverUrl}
                alt={currentSong.title}
                wrapperClassName="w-14 h-14 rounded-2xl sm:w-16 sm:h-16"
                className={`w-14 h-14 sm:w-16 sm:h-16 rounded-2xl object-cover shadow-2xl transition-all duration-500 ${
                  isPlaying ? 'scale-100' : 'scale-95 opacity-80'
                }`}
              />
              {isPlaying && (
                <div className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-[#62f5c4] flex items-center justify-center shadow-[0_0_10px_#62f5c4]">
                  <span className="w-2 h-2 rounded-full bg-black animate-pulse" />
                </div>
              )}
            </div>
            <div>
              <h1 className="text-lg sm:text-2xl font-extrabold font-heading tracking-tight text-white drop-shadow-md truncate max-w-xs sm:max-w-md">
                {currentSong.title}
              </h1>
              <p className="text-xs sm:text-sm text-[#62f5c4] font-semibold mt-0.5">
                {activeArtist} {currentSong.album?.name ? `• ${currentSong.album.name}` : ''}
              </p>
              {demoMode && <p className="mt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-[#b8ffe2]">{currentSong.source === 'local' ? t('player.localDemoBadge') : t('player.demoBadge')}</p>}
              {obsStagePublishing && (
                <p className="mt-1 inline-flex items-center gap-1.5 rounded-full border border-[#62f5c4]/30 bg-[#62f5c4]/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[#b8ffe2]" role="status">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#62f5c4]" aria-hidden="true" />
                  {t('player.obsPublishing')}
                </p>
              )}
            </div>
          </div>}

          {/* Echora Kinetic Lyrics Animation Stage */}
          {isYouTubeVideoMode ? (
            <div className="flex min-h-0 flex-1 items-center justify-center px-0 py-4 sm:px-4 sm:py-6">
              <YouTubePlayer videoMode />
            </div>
          ) : (
            <>
              {currentSong.source === 'ytmusic' && <YouTubePlayer immersive={displayMode === 'stage'} concealed={displayMode === 'full' && showPlaylistDrawer} />}
              {displayMode === 'full' && showPlaylistDrawer && currentSong.source === 'ytmusic' && (
                <p className="pointer-events-none absolute bottom-6 right-6 z-20 hidden rounded-xl border border-white/10 bg-[#07090e]/80 px-3 py-2 text-[11px] font-semibold text-slate-300 backdrop-blur md:block">{t('player.ytConcealedHint')}</p>
              )}
            </>
          )}
          {!isYouTubeVideoMode && <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
            {isLoadingLyrics ? (
              <StageSkeleton />
            ) : showLyriclessSoundscape ? (
              <LyriclessSoundscapeStage
                coverUrl={currentSong.coverUrl}
                songTitle={currentSong.title}
                songArtist={activeArtist}
                displayedTime={displayedLyricsTime}
                duration={duration}
                isPlaying={isPlaying}
                theme={currentTheme}
              />
            ) : (
              <Suspense fallback={<StageSkeleton />}>
                <OriginalFoliaVisualizerStage
                  lines={stageLines}
                  activeLineIndex={activeLineIndex}
                  displayedTime={displayedLyricsTime}
                  timeProvider={stageClockProvider}
                  isPlaying={isPlaying}
                  theme={currentTheme}
                  visualizerMode={activeVisualizer}
                  coverUrl={currentSong.coverUrl}
                  seed={`${currentSong.source}:${currentSong.id}`}
                  songTitle={currentSong.title}
                  songArtist={activeArtist}
                  onSeekLine={seek}
                  onResyncLine={resyncLyricLine}
                  backgroundMode={backgroundMode}
                  latentColor={latentColor}
                  visualizerTunings={visualizerTunings}
                  isPlayerChromeHidden={false}
                  settingsOpen={displayMode === 'stage' && showTuning}
                />
              </Suspense>
            )}
          </div>}

          {showTuning && (
            <Suspense fallback={<PanelSkeleton />}>
              <OriginalFoliaTuningPanel
                mode={activeVisualizer}
                autoMode={autoVisualizer}
                onAutoModeChange={setAutoVisualizer}
                onModeChange={(nextMode) => { setAutoVisualizer(false); setActiveVisualizer(nextMode); }}
                onClose={() => setShowTuning(false)}
                backgroundMode={backgroundMode}
                onBackgroundModeChange={setBackgroundMode}
                latentColor={latentColor}
                onLatentColorChange={setLatentColor}
                tunings={visualizerTunings}
                onTuningsChange={(next) => setVisualizerTunings(next)}
              />
            </Suspense>
          )}
          {/* 靈動詞島: an opt-in readout over the stage. Bottom-left because the chrome lives
              bottom-centre and the panel hotspot owns the bottom-right corner. Hidden while the
              tuning panel is open, so it never sits under a settings slider.

              It used to be stage-only, on the reasoning that 'full' already shows the lyric
              column. That is true for the visualizer modes, which are scenes, but the island is a
              readout: leaving the immersive stage is a layout change, not a request to turn the
              readout off. Toggling it off with the panel button is how it goes away. */}
          {/* Top-centre, hung from the top edge like the iOS Dynamic Island it models: that is where
              a "island" lives, and it is the one strip of the stage no other chrome claims. It is
              offset by the safe-area inset so it does not sit under a notch or the status bar on an
              installed PWA, and it is `pointer-events-none` at the wrapper so the stage behind it
              stays clickable. */}
          {lyricsIsland && !showTuning && !isChromeHidden && (
            <div
              className="pointer-events-none absolute left-1/2 top-3 z-30 flex -translate-x-1/2 justify-center px-3"
              style={{ top: 'calc(0.75rem + env(safe-area-inset-top, 0px))' }}
            >
              <LyricsIsland
                currentTime={islandTime}
                currentLineIndex={activeLineIndex}
                lines={stageLines}
                theme={islandTheme}
                coverUrl={currentSong?.coverUrl}
                size="compact"
                paused={!isPlaying}
                onSeekLine={seek}
              />
            </div>
          )}
          {/* 全螢幕只有這一列：播放控制 │ 面板按鈕 │ 退出全螢幕。全部併在一起，
              不會再有浮動按鈕疊在上面。 */}
          {displayMode === 'stage' && !showTuning && !isChromeHidden && (
            <ImmersiveChrome
              isPlaying={isPlaying}
              showTransport={currentSong.source === 'ytmusic' || isFileAudioSource(currentSong.source)}
              onPrev={prev}
              onNext={next}
              onPlayPause={handlePlayPause}
            >
              <span aria-hidden="true" className="mx-1 hidden h-7 w-px bg-white/15 sm:block" />
              <PanelToggle
                inline
                isOpen={isPanelOpen}
                onToggle={() => setIsPanelOpen(value => !value)}
                onOpenCommandPalette={() => setIsPaletteOpen(true)}
              />
              <span aria-hidden="true" className="mx-1 hidden h-7 w-px bg-white/15 sm:block" />
              <button
                type="button"
                onClick={() => void leaveImmersiveStage()}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-white/15 bg-black/35 px-3 py-2 text-xs font-bold text-white/85 backdrop-blur-xl transition hover:bg-white/10 hover:text-white"
                aria-label={t('panel.exitFullscreen')}
              >
                <Minimize2 aria-hidden="true" className="h-4 w-4" />
                <span className="hidden sm:inline">{t('panel.exitFullscreen')}</span>
              </button>
            </ImmersiveChrome>
          )}

          {/* Bottom controls are intentionally not rendered in immersive mode, and H hides
              the progress bar together with the bottom-right button. */}
          {displayMode !== 'stage' && !isChromeHidden && (
            <TransportBar
              isYouTubeVideoMode={isYouTubeVideoMode}
              isPlaying={isPlaying}
              displayedTime={displayedTime}
              duration={duration}
              isSeeking={isSeeking}
              seekPreviewTime={seekPreviewTime}
              activeVisualizer={activeVisualizer}
              onSeekPreview={setSeekPreviewTime}
              onSeekStart={() => setIsSeeking(true)}
              onSeekCommit={() => {
                if (seekPreviewTime !== null) seek(seekPreviewTime);
                setIsSeeking(false);
                setSeekPreviewTime(null);
              }}
              onPrev={prev}
              onNext={next}
              onPlayPause={handlePlayPause}
              onEnterStage={() => void enterImmersiveStage()}
              lyricsOffsetLabel={lyricsOffsetLabel}
              onNudgeLyricsOffset={adjustStageLyricsOffset}
              onResetLyricsOffset={resetStageLyricsOffset}
            />
          )}
        </main>
      </div>

      {/* 左上角 hover 返回只屬於一般播放頁；全螢幕裡由底部那一列的「退出全螢幕」負責離開。 */}
      {displayMode !== 'stage' && !isChromeHidden && (
        <div className="group pointer-events-none fixed left-0 top-0 z-[55] flex h-20 w-32 items-start p-3">
          <button
            type="button"
            onClick={() => navigate('/app')}
            aria-label={t('panel.backHotspot')}
            className="pointer-events-auto flex items-center gap-1.5 rounded-xl border border-white/15 bg-black/35 px-3 py-2 text-xs font-bold text-white opacity-0 backdrop-blur-md transition-all duration-200 hover:bg-black/50 focus-visible:opacity-100 group-hover:opacity-100"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            {t('panel.backHotspot')}
          </button>
        </div>
      )}

      {/* 播放頁面 chrome: the bottom-right button and the floating control panel it expands.
          Both modes share this one panel — inside the stage it is the only control surface
          left besides 退出全螢幕 — and H hides it. */}
      {!isChromeHidden && (
        <>
          {/* 全螢幕裡的面板按鈕已經併進底部那一列，這裡只負責一般播放頁的浮動按鈕。 */}
          {displayMode !== 'stage' && (
            <PanelToggle
              isOpen={isPanelOpen}
              onToggle={() => setIsPanelOpen(value => !value)}
              onOpenCommandPalette={() => setIsPaletteOpen(true)}
            />
          )}

          <UnifiedPanel
            isOpen={isPanelOpen}
            activeTab={panelTab}
            onTabChange={setPanelTab}
            onClose={() => setIsPanelOpen(false)}
            song={currentSong}
            isLiked={isCurrentSongLiked}
            onToggleLike={toggleCurrentSongLike}
            transparentBackground={transparentBackground}
            onToggleTransparentBackground={() => setTransparentBackground(!transparentBackground)}
            lyricsIsland={lyricsIsland}
            onToggleLyricsIsland={() => setLyricsIsland(!lyricsIsland)}
            onOpenSettings={() => navigate('/settings')}
            onBackHome={() => navigate('/app')}
            lyrics={{
              isMatching: isLoadingLyrics,
              statusTitle: lyricsStageStatus.title,
              statusCopy: lyricsStageStatus.copy,
              lyricsOffsetSeconds,
              lyricsOffsetLabel,
              origin: currentLyrics?.origin,
              onMatchOnline: () => { void rematchLyrics(); },
              onImportLyrics: importLyricsText,
              onAdjustOffset: adjustStageLyricsOffset,
              onResetOffset: resetStageLyricsOffset,
              segmentation,
              activeLineSplit,
              activeLineText: activeStageLine?.fullText ?? null,
              manualSearch: currentSong ? {
                songTitle: currentSong.title,
                songArtist: currentSongArtistName,
                songDuration: currentSong.durationMs ? currentSong.durationMs / 1000 : undefined,
                onSearch: (query, signal) => searchLrcLib(query, { signal }),
                onApply: applyLrcLibTrack,
              } : undefined,
            }}
            controls={{
              // Volume is chrome-only furniture; the stage keeps it keyboard-only (↑ / ↓ / M).
              showVolume: displayMode !== 'stage',
              loopMode,
              onToggleLoop: cycleLoopMode,
              isLiked: isCurrentSongLiked,
              onToggleLike: toggleCurrentSongLike,
              aiThemeState: aiTheme.state,
              hasSongAiTheme: aiTheme.hasSongTheme,
              canGenerateAiTheme: aiTheme.canGenerate,
              aiThemeError: aiTheme.error,
              onGenerateAiTheme: aiTheme.generate,
              themeName: currentTheme.name,
              onOpenThemeQuickEditor: () => setIsThemeQuickEditorOpen(true),
              isDaylight: activeTheme === 'light',
              onToggleDaylight: toggleTheme,
              activeVisualizer,
              onVisualizerChange: (mode) => { setAutoVisualizer(false); setActiveVisualizer(mode); },
              autoVisualizer,
              onAutoVisualizerChange: setAutoVisualizer,
              backgroundMode,
              onBackgroundModeChange: setBackgroundMode,
              latentColor,
              onLatentColorChange: setLatentColor,
              onOpenFullTuning: () => { setIsPanelOpen(false); setShowTuning(true); },
            }}
            queue={{
              playlist,
              currentIndex,
              isPlaying,
              shouldScrollToCurrent: isPanelOpen && panelTab === 'queue',
              onPlaySong: (song) => play(song, playlist),
              onShuffle: () => applyQueueEdit(shuffleQueue(playlist, currentIndex)),
              onMoveToNext: (index) => applyQueueEdit(moveSongToNext(playlist, currentIndex, index)),
              onMoveToEnd: (index) => applyQueueEdit(moveSongToEnd(playlist, currentIndex, index)),
              onRemove: (index) => applyQueueEdit(removeSongAt(playlist, currentIndex, index)),
            }}
            account={{
              activeSource,
              youtubeConnected,
              youtubeProfile,
              spotifyConnected,
              spotifyAvailable,
              favoriteCount: favoriteSongs.length,
              recentCount: recentSongs.length,
              onSetActiveSource: setActiveSource,
              youtubeConnectionState,
            onConnectYouTube: () => { void connectYouTube(); },
              onSwitchYouTube: () => { void switchYouTubeAccount(); },
              onDisconnectYouTube: disconnectYouTube,
              onConnectSpotify: () => { void connectSpotify(); },
              onDisconnectSpotify: disconnectSpotify,
              onOpenSettings: () => navigate('/settings'),
            }}
            themeQuickEditorTheme={isThemeQuickEditorOpen ? currentTheme : null}
            onCloseThemeQuickEditor={() => setIsThemeQuickEditorOpen(false)}
            onSaveTheme={(theme) => { setTheme(theme); setIsThemeQuickEditorOpen(false); }}
          />
        </>
      )}

      {isChromeHidden && (
        <p className="pointer-events-none fixed bottom-4 left-1/2 z-[55] -translate-x-1/2 rounded-full border border-white/10 bg-black/45 px-3 py-1.5 text-[10px] font-semibold text-slate-300 backdrop-blur-md">
          {t('panel.chromeHiddenHint')}
        </p>
      )}

      <CommandPalette
        open={isPaletteOpen}
        commands={paletteCommands}
        onClose={() => setIsPaletteOpen(false)}
      />

      {showConnectModal && (
        <ConnectModal
          dialogRef={connectModalRef}
          spotifyAvailable={spotifyAvailable}
          activeSource={activeSource}
          spotifyError={spotifyError}
          youtubeError={youtubeError}
          youtubeConnectionState={youtubeConnectionState}
          youtubeConnected={youtubeConnected}
          spotifyConnected={spotifyConnected}
          onClose={closeConnectModal}
          onConnectYouTube={() => void connectYouTube()}
          onSwitchYouTube={() => void switchYouTubeAccount()}
          onDisconnectYouTube={() => { disconnectYouTube(); setShowConnectModal(false); }}
          onConnectSpotify={() => void connectSpotify()}
          onDisconnectSpotify={() => { disconnectSpotify(); setShowConnectModal(false); }}
        />
      )}
    </div>
  );
}
