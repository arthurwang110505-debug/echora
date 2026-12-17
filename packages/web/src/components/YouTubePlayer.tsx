import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { usePlayer } from '../contexts/PlayerContext';
import { extractYouTubeVideoId } from '@echora/core';
import { clearExtrapolatedClock, sampleExtrapolatedClock } from '../playback/extrapolatedClock';
import { recordDiagnostic } from '../lib/diagnostics';
import YouTubeFailureMessage from './YouTubeFailureMessage';
import { derivePlaybackVolume } from '../playback/volumeState';
import { YOUTUBE_FADE_OUT_MS, YOUTUBE_FADE_STEP_MS, isYouTubeTrackChange, resolveYouTubeEndAction, resolveYouTubeFadeInGain, resolveYouTubeFadeOutGain } from '../playback/youtubeCrossfade';

declare global { interface Window { YT?: any; onYouTubeIframeAPIReady?: () => void; } }

export function getYouTubeSurfaceClass(immersive: boolean) {
  return immersive
    ? 'fixed bottom-[max(6rem,env(safe-area-inset-bottom))] left-1/2 z-[60] w-[min(356px,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-2xl border border-[#62f5c4]/45 bg-black shadow-2xl md:bottom-20 md:left-auto md:right-5 md:translate-x-0'
    : 'fixed bottom-[max(7rem,calc(env(safe-area-inset-bottom)+6rem))] right-3 z-[60] w-[min(356px,calc(100vw-1.5rem))] overflow-hidden rounded-2xl border border-[#62f5c4]/45 bg-black shadow-2xl sm:right-5 sm:bottom-5';
}

export function getYouTubeVideoSurfaceClass() {
  return 'relative z-20 w-full max-w-5xl overflow-hidden rounded-3xl border border-white/10 bg-black shadow-2xl aspect-video';
}

export default function YouTubePlayer({ immersive = false, concealed = false, videoMode = false }: { immersive?: boolean; concealed?: boolean; videoMode?: boolean }) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<any>(null);
  const disposedRef = useRef(false);
  /**
   * The track change currently dissolving, if any.
   *
   * A `load` for a different video first ramps the outgoing track down, waits
   * `YOUTUBE_FADE_OUT_MS`, and only then calls `loadVideoById` so the new track
   * starts silent and ramps up (`youtubeCrossfade.ts`). Holding the pending load
   * here - rather than firing it immediately and fading afterwards - is what makes
   * the change sound like a dissolve instead of a cut followed by a fade.
   */
  const pendingLoadRef = useRef<string | null>(null);
  const fadeTimerRef = useRef<number | null>(null);
  /**
   * The load/play intent that arrived before the IFrame player signalled `onReady`.
   *
   * Selecting a song in the library calls `play()` (which queues a `load` command) and only then
   * navigates to `/player`, where this component mounts. Handling that command on mount used to
   * find no player and silently drop it; `onReady` then *cued* the video, leaving the stage at
   * 0:00 with only YouTube's tiny native surface to press. Queuing the intent here lets `onReady`
   * consume it exactly once and actually start playback.
   */
  const playerReadyRef = useRef(false);
  const queuedVideoIdRef = useRef<string | null>(null);
  const queuedPlayRef = useRef(false);
  const appliedCommandSeqRef = useRef(0);
  const { currentSong, isPlaying, volume, isMuted, youtubeError, playbackState } = usePlayer();

  useEffect(() => {
    if (currentSong?.source !== 'ytmusic') return;
    disposedRef.current = false;
    if (!hostRef.current && containerRef.current) {
      const host = document.createElement('div');
      hostRef.current = host;
      host.className = videoMode ? 'h-full w-full' : '';
      containerRef.current.replaceChildren(host);
    }
    const create = () => {
      if (disposedRef.current || !hostRef.current || !window.YT?.Player || playerRef.current) return;
      playerRef.current = new window.YT.Player(hostRef.current, {
        width: videoMode ? '100%' : '356',
        height: videoMode ? '100%' : '200',
        playerVars: { playsinline: 1, origin: window.location.origin, controls: videoMode ? 1 : 0, rel: 0 },
        events: {
          onReady: (event: any) => {
            playerReadyRef.current = true;
            const state = usePlayer.getState();
            if (typeof event.target.setVolume === 'function') event.target.setVolume(Math.round(derivePlaybackVolume(state.volume, state.isMuted) * 100));
            // Consume any load/play intent queued before the player existed. A queued intent
            // means the listener just picked this song, so it must *load* (autoplay), not cue:
            // cueing is only right for a restored session that never asked to hear anything yet.
            const command = state.youtubeCommand;
            const queuedVideoId = queuedVideoIdRef.current;
            queuedVideoIdRef.current = null;
            const commandVideoId = command.action === 'load' && command.seq > appliedCommandSeqRef.current
              ? extractYouTubeVideoId(command.url)
              : null;
            if (commandVideoId) appliedCommandSeqRef.current = command.seq;
            const shouldAutoplay = queuedVideoId !== null || commandVideoId !== null || queuedPlayRef.current;
            queuedPlayRef.current = false;
            const videoId = queuedVideoId || commandVideoId || extractYouTubeVideoId(state.currentSong?.audioUrl || state.currentSong?.id);
            if (videoId) {
              // A fresh video is a new timeline: drop the old extrapolation rather than letting
              // it coast into the next song's first lyric.
              clearExtrapolatedClock();
              if (shouldAutoplay) {
                event.target.loadVideoById(videoId);
                usePlayer.setState({ isPlaying: false, playbackState: 'loading', currentTime: 0, youtubeError: null });
              } else {
                event.target.cueVideoById(videoId);
                usePlayer.setState({ isPlaying: false, playbackState: 'paused', currentTime: 0, youtubeError: null });
              }
            }
          },
          onStateChange: (event: any) => {
            if (disposedRef.current) return;
            const state = usePlayer.getState();
            const duration = Number(event.target.getDuration?.() || state.duration);
            const currentTime = Number(event.target.getCurrentTime?.() || 0);
            // Every transition is also a trustworthy position sample, and the ones that stop
            // playback must stop the extrapolated clock with them: a paused timeline that keeps
            // coasting would walk the lyrics off the screen.
            if (event.data === window.YT.PlayerState.PLAYING) {
              sampleExtrapolatedClock(currentTime, { reset: true });
              usePlayer.setState({ isPlaying: true, playbackState: 'playing', currentTime: Number.isFinite(currentTime) ? currentTime : state.currentTime, duration: Number.isFinite(duration) ? duration : state.duration, youtubeError: null });
            }
            if (event.data === window.YT.PlayerState.BUFFERING) {
              // Buffering is not a timeline change; hold the clock where it was so the next sample
              // does not read as a seek.
              usePlayer.setState({ isPlaying: false, playbackState: 'buffering', currentTime: Number.isFinite(currentTime) ? currentTime : state.currentTime, duration: Number.isFinite(duration) ? duration : state.duration });
            }
            if (event.data === window.YT.PlayerState.PAUSED || event.data === window.YT.PlayerState.CUED) {
              sampleExtrapolatedClock(currentTime, { reset: true });
              usePlayer.setState({ isPlaying: false, playbackState: 'paused', currentTime, duration });
            }
            if (event.data === window.YT.PlayerState.ENDED) {
              // A finished track advances the queue. Before this it set `ended` and
              // stopped: the player went dead at the end of every song and the
              // playlist never moved on, while local audio had always called
              // `next()` from its own `ended` handler.
              //
              // The branch mirrors `tickTime` in playerStore, which is the app's one
              // definition of "a track reached its end", so YouTube and local
              // playback cannot disagree about what `loopMode` means.
              usePlayer.setState({ isPlaying: false, playbackState: 'ended', currentTime, duration });
              if (resolveYouTubeEndAction(state.loopMode) === 'restart') {
                usePlayer.getState().seek(0);
                usePlayer.getState().playPause();
              } else {
                usePlayer.getState().next();
              }
              return;
            }
          },
          onError: (event: any) => {
            recordDiagnostic('youtube_error', { code: Number(event.data) || 0 });
            // The IFrame API's numeric codes are evidence, not copy: they go in `detail` so the
            // screen can show the translated sentence and the code separately, and so this file
            // stops holding five user-facing strings that no translation pass could reach.
            const known = [2, 5, 100, 101, 150].includes(Number(event.data));
            usePlayer.setState({
              isPlaying: false,
              playbackState: 'error',
              youtubeError: known
                ? { code: 'player_error', detail: `YT ${event.data}` }
                : { code: 'unknown', detail: `YT ${event.data}` },
            });
          },
        },
      });
    };
    const readyHandler = () => create();
    if (window.YT?.Player) create();
    else {
      window.onYouTubeIframeAPIReady = readyHandler;
      if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
        const script = document.createElement('script');
        script.src = 'https://www.youtube.com/iframe_api';
        script.async = true;
        document.head.appendChild(script);
      }
    }
    return () => {
      disposedRef.current = true;
      playerReadyRef.current = false;
      // A dissolve outliving its player would drive a destroyed iframe's volume.
      if (fadeTimerRef.current !== null) {
        window.clearInterval(fadeTimerRef.current);
        fadeTimerRef.current = null;
      }
      pendingLoadRef.current = null;
      if (window.onYouTubeIframeAPIReady === readyHandler) window.onYouTubeIframeAPIReady = undefined;
      const player = playerRef.current;
      playerRef.current = null;
      try { player?.stopVideo?.(); } catch { /* The player may have been removed by the browser. */ }
      try { player?.destroy?.(); } catch { /* The player may have already disposed itself. */ }
      hostRef.current = null;
      if (containerRef.current) containerRef.current.replaceChildren();
    };
  }, [currentSong?.source, videoMode]);

  const youtubeCommand = usePlayer(state => state.youtubeCommand);

  /**
   * Cancels any dissolve in flight and restores the iframe to the user's own level.
   *
   * Called before every new dissolve and on teardown. A half-finished ramp must
   * never be left applied: the volume is the user's, and the next track has to
   * start from it, not from wherever the previous fade happened to stop.
   */
  const cancelDissolve = () => {
    if (fadeTimerRef.current !== null) {
      window.clearInterval(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
    pendingLoadRef.current = null;
    const state = usePlayer.getState();
    if (typeof playerRef.current?.setVolume === 'function') {
      playerRef.current.setVolume(Math.round(derivePlaybackVolume(state.volume, state.isMuted) * 100));
    }
  };

  /**
   * Loads `videoId`, dissolving the change when a different track is playing.
   *
   * A first load, a re-selection of the same video, and a load while nothing is
   * audible all skip straight to `loadVideoById`: there is no outgoing audio to
   * fade, and delaying the very first track by 280 ms would read as a stall.
   */
  const startDissolve = (videoId: string) => {
    const player = playerRef.current;
    const state = usePlayer.getState();
    const canLoad = !disposedRef.current && typeof player?.loadVideoById === 'function';
    const currentVideoId = extractYouTubeVideoId(state.currentSong?.audioUrl || state.currentSong?.id);
    const shouldDissolve = canLoad
      && state.isPlaying
      && isYouTubeTrackChange(currentVideoId, videoId)
      && currentVideoId !== videoId;

    if (!shouldDissolve) {
      cancelDissolve();
      if (canLoad) player.loadVideoById(videoId);
      return;
    }

    // A second load arriving mid-fade wins: drop the half-finished ramp and start
    // the new one from the level the user actually set.
    cancelDissolve();
    const audibleGain = derivePlaybackVolume(state.volume, state.isMuted);
    const startedAt = performance.now();

    fadeTimerRef.current = window.setInterval(() => {
      if (disposedRef.current || typeof playerRef.current?.setVolume !== 'function') {
        cancelDissolve();
        return;
      }
      const elapsed = performance.now() - startedAt;
      const gain = resolveYouTubeFadeOutGain(elapsed, YOUTUBE_FADE_OUT_MS);

      if (gain > 0) {
        playerRef.current.setVolume(Math.round(audibleGain * gain * 100));
        return;
      }

      // The outgoing track is silent. Swap sources now, so the incoming track is
      // the one that fades up rather than the one that starts at full volume.
      window.clearInterval(fadeTimerRef.current ?? undefined);
      fadeTimerRef.current = null;
      if (disposedRef.current) return;
      if (typeof playerRef.current?.setVolume === 'function') playerRef.current.setVolume(0);
      if (pendingLoadRef.current) playerRef.current.loadVideoById(pendingLoadRef.current);
      pendingLoadRef.current = null;
      startFadeIn(audibleGain);
    }, YOUTUBE_FADE_STEP_MS);

    pendingLoadRef.current = videoId;
  };

  /** Ramps the freshly loaded track up to `audibleGain`. */
  const startFadeIn = (audibleGain: number) => {
    if (fadeTimerRef.current !== null) window.clearInterval(fadeTimerRef.current);
    const startedAt = performance.now();
    fadeTimerRef.current = window.setInterval(() => {
      if (disposedRef.current || typeof playerRef.current?.setVolume !== 'function') {
        cancelDissolve();
        return;
      }
      const elapsed = performance.now() - startedAt;
      const gain = resolveYouTubeFadeInGain(elapsed);
      playerRef.current.setVolume(Math.round(audibleGain * gain * 100));
      if (gain >= 1) {
        window.clearInterval(fadeTimerRef.current ?? undefined);
        fadeTimerRef.current = null;
      }
    }, YOUTUBE_FADE_STEP_MS);
  };

  useEffect(() => {
    if (!youtubeCommand || youtubeCommand.seq === 0) return;
    if (youtubeCommand.action === 'load') {
      const videoId = extractYouTubeVideoId(youtubeCommand.url);
      if (!videoId) {
        usePlayer.setState({ isPlaying: false, playbackState: 'error', youtubeError: { code: 'no_playable_video' } });
        return;
      }
      // Before `onReady` there is no player to load into. Queue the intent instead of dropping
      // it — `onReady` consumes it and starts the video (see the refs above).
      if (!playerReadyRef.current || typeof playerRef.current?.loadVideoById !== 'function') {
        queuedVideoIdRef.current = videoId;
        return;
      }
      appliedCommandSeqRef.current = youtubeCommand.seq;
      startDissolve(videoId);
      return;
    }
    if (youtubeCommand.action === 'play') {
      if (!disposedRef.current && playerReadyRef.current && typeof playerRef.current?.playVideo === 'function') playerRef.current.playVideo();
      else queuedPlayRef.current = true;
      return;
    }
    if (youtubeCommand.action === 'pause') {
      if (!disposedRef.current && typeof playerRef.current?.pauseVideo === 'function') playerRef.current.pauseVideo();
      return;
    }
    if (youtubeCommand.action === 'seek' && typeof playerRef.current?.seekTo === 'function' && Number.isFinite(youtubeCommand.time)) {
      playerRef.current.seekTo(youtubeCommand.time, true);
    }
  }, [youtubeCommand]);

  useEffect(() => {
    // Mute is a flag now, so the iframe must follow the derived level instead of a zeroed volume.
    // While a dissolve is running the ramp owns the volume; writing the user's level here would
    // snap a half-faded track back to full and the fade would be heard as a stutter.
    if (fadeTimerRef.current !== null) return;
    if (typeof playerRef.current?.setVolume === 'function') playerRef.current.setVolume(Math.round(derivePlaybackVolume(volume, isMuted) * 100));
  }, [volume, isMuted]);

  // Sampling and publishing are two different jobs with two different rates.
  //
  // The extrapolated clock wants frequent measurements, because every sample corrects the drift;
  // React wants few store writes, because each one re-renders the player chrome. Reading
  // `getCurrentTime()` is a property access into the iframe, not a request, so sampling at 50 ms is
  // cheap - it is the `setState` that is not.
  useEffect(() => {
    let publishedAt = 0;
    const timer = window.setInterval(() => {
      if (disposedRef.current || typeof playerRef.current?.getCurrentTime !== 'function' || currentSong?.source !== 'ytmusic') return;
      const state = usePlayer.getState();
      if (!state.isPlaying) return;
      const currentTime = Number(playerRef.current.getCurrentTime() || 0);
      if (!Number.isFinite(currentTime)) return;
      sampleExtrapolatedClock(currentTime);
      const now = Date.now();
      if (now - publishedAt < 250) return;
      publishedAt = now;
      const duration = Number(playerRef.current.getDuration?.() || state.duration);
      if (Number.isFinite(duration) && Math.abs(currentTime - state.currentTime) > 0.04) usePlayer.setState({ currentTime, duration });
    }, 50);
    return () => window.clearInterval(timer);
  }, [currentSong]);

  // The official IFrame Player API requires a rendered viewport of at least 200×200px.
  // Keep its native play surface visible until the user starts audio so browsers can preserve the gesture.
  const awaitingUserGesture = currentSong?.source === 'ytmusic' && !isPlaying;
  const isBuffering = playbackState === 'buffering';
  const statusMessage = isBuffering ? t('player.ytBuffering') : t('player.ytGestureHint');
  const visibleSurfaceClass = videoMode ? getYouTubeVideoSurfaceClass() : getYouTubeSurfaceClass(immersive);
  const surfaceClass = concealed
    ? `${visibleSurfaceClass} pointer-events-none opacity-0`
    : awaitingUserGesture || videoMode
      ? visibleSurfaceClass
      : 'pointer-events-none fixed -left-[10000px] top-0 h-[200px] w-[356px] overflow-hidden';
  // One obvious step, in Echora's own chrome: when autoplay was blocked the native surface is a
  // small muted box in a corner and its play glyph is easy to miss entirely. This button goes
  // through the store's play intent (the same path the transport uses), so before the player is
  // ready it queues instead of doing nothing, and state text stays in sync with what happens.
  const startYouTubeAudio = () => usePlayer.getState().playPause();
  return <div className={surfaceClass} aria-hidden={concealed || (!awaitingUserGesture && !videoMode)} aria-label={concealed ? undefined : t('player.ytNativePlayer')}>
    {awaitingUserGesture && !concealed && (youtubeError
      ? <div role="alert" className="pointer-events-none absolute inset-x-0 top-0 z-10 bg-rose-950/90 px-3 py-2 text-center text-xs font-semibold text-rose-100"><YouTubeFailureMessage failure={youtubeError} compact /></div>
      : videoMode || isBuffering
        ? <div role="status" className="pointer-events-none absolute inset-x-0 top-0 z-10 bg-black/70 px-3 py-2 text-center text-xs font-semibold text-white">{statusMessage}</div>
        : (
          <div role="status" className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/65 px-4 py-3 text-center">
            <p className="text-xs font-semibold leading-5 text-white">{statusMessage}</p>
            <button
              type="button"
              onClick={startYouTubeAudio}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[#62f5c4] px-5 py-2.5 text-sm font-extrabold text-black shadow-[0_0_24px_rgba(98,245,196,0.45)] transition hover:brightness-110 active:scale-95"
            >
              {t('player.ytStartAudio')}
            </button>
          </div>
        ))}

    <div ref={containerRef} className={videoMode ? 'h-full w-full aspect-video' : undefined} />
  </div>;
}
