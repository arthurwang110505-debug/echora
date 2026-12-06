import {
  Component,
  type ErrorInfo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { useMotionValue } from "framer-motion";
import type { Line, ThemeConfig } from "@echora/core";
import i18n from "../i18n";
import { resolveStageAudioBands } from "../playback/audioBands";
import { sampleLocalAudioBands } from "../playback/localAudioAnalyser";
import { beginStageProbe, endStageProbe, installStageProbeGlobals } from "../utils/stageProbe";
import OriginalVisualizerRenderer from "./OriginalVisualizerRendererProxy";
import { toOriginalTheme } from '../original-folia-visualizers/themeAdapter';
import { DEFAULT_LATENT_BACKGROUND_TUNING } from '../types';

type OriginalMode =
  | "classic"
  | "cadenza"
  | "tempera"
  | "lumiere"
  | "partita"
  | "fume"
  | "monet"
  | "cappella"
  | "pendolo"
  | "sonnet"
  | "claddagh"
  | "diorama"
  | "tilt"
  | "island";

interface Props {
  lines: Line[];
  activeLineIndex: number;
  displayedTime: number;
  isPlaying?: boolean;
  theme: ThemeConfig;
  visualizerMode?: string;
  coverUrl?: string;
  songTitle?: string;
  songArtist?: string;
  /**
   * Identifies the song, and changes exactly when the song does (upstream Folia passes `song.id`).
   *
   * The visualizers tell "a new song started" from "the same song re-rendered" by this value - 镜台
   * flies to a new corridor, Sonnet/Tempera dissolve, Pendolo resets its rail. Without it they fell
   * back to defaults that did not compare equal to what they stored, so 镜台 treated every render as
   * a song change. Defaults to title + artist for hosts that have no id (OBS overlay, landing).
   */
  seed?: string | number;
  onSeekLine: (timeSec: number) => void;
  /** Shift the lyric timeline so this line lands under the playhead. */
  onResyncLine?: (timeSec: number) => void;
  audioBands?: {
    bass: number;
    lowMid: number;
    mid: number;
    vocal: number;
    treble: number;
  };
  backgroundMode?: string;
  /** Latent background colour (`#RRGGBB`); unset follows the cover art. */
  latentColor?: string | null;
  visualizerTunings?: Record<string, unknown>;
  isPlayerChromeHidden?: boolean;
  settingsOpen?: boolean;
  /**
   * Overrides the clock the stage animates from, sampled once per frame while playing.
   *
   * `displayedTime` is a prop, so it only moves the stage when React re-renders it, and for local
   * playback those re-renders ride `timeupdate` at ~4 Hz - useless for a remote source that pushes
   * a clock anchor a few times a second, and too coarse for per-glyph animation locally. A provider
   * lets the stage's existing rAF loop read a continuous position at 60 fps with no React churn
   * (see src/pages/ObsStage.tsx).
   *
   * Returning null means "no opinion this frame" and falls through to `displayedTime`. A provider
   * is also the only place the lyrics offset is applied, so it must answer an offset-adjusted
   * time - the stage has no idea the offset exists.
   */
  timeProvider?: () => number | null;
}

const MODES: OriginalMode[] = [
  "classic",
  "cadenza",
  "tempera",
  "lumiere",
  "partita",
  "fume",
  "monet",
  "cappella",
  "pendolo",
  "sonnet",
  "claddagh",
  "diorama",
  "tilt",
  "island",
];

// Each mode's scene ships in its own chunk (see lazyVisualizer). After the player
// has mounted and the browser goes idle, walk the remaining mode chunks plus the
// Pixi runtime each of the two WebGL modes loads on demand, one at a time. import.meta.glob keeps these as dynamic
// loaders, so nothing here changes the module graph for the type checker and the
// chunks are exactly the ones the lazy entries load. Switching modes later simply
// never waits on a download or a main-thread parse spike.
let hasScheduledStagePrefetch = false;

const STAGE_MODE_CHUNK_LOADERS = import.meta.glob<Promise<unknown>>(
  "../original-folia-visualizers/*/Visualizer*.tsx",
);
const STAGE_RUNTIME_CHUNK_LOADERS = import.meta.glob<Promise<unknown>>([
  "../original-folia-visualizers/sonnet/createSonnetPixiRuntime.ts",
  "../original-folia-visualizers/tempera/createTemperaPixiRuntime.ts",
  "../original-folia-visualizers/lumiere/createLumierePixiRuntime.ts",
]);

const scheduleStagePrefetch = () => {
  if (hasScheduledStagePrefetch || typeof window === "undefined") return;
  hasScheduledStagePrefetch = true;

  const preloadJobs = [
    ...Object.values(STAGE_MODE_CHUNK_LOADERS),
    ...Object.values(STAGE_RUNTIME_CHUNK_LOADERS),
  ];

  const runSequentially = async () => {
    for (const job of preloadJobs) {
      try {
        await job();
      } catch {
        // Prefetching is best effort; the mode's own loader retries on demand.
      }
    }
  };

  const idleApi = (
    window as Window & {
      requestIdleCallback?: (
        callback: () => void,
        options?: { timeout: number },
      ) => number;
    }
  ).requestIdleCallback;
  if (typeof idleApi === "function") {
    idleApi(
      () => {
        void runSequentially();
      },
      { timeout: 6000 },
    );
  } else {
    window.setTimeout(() => {
      void runSequentially();
    }, 2500);
  }
};

const shouldSkipStagePrefetch = () => {
  if (typeof window === 'undefined') return true;
  const lowCoreCount = typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency <= 4;
  const lowMemory = typeof (navigator as Navigator & { deviceMemory?: number }).deviceMemory === 'number'
    && ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 4;
  const touchDevice = navigator.maxTouchPoints > 0
    || window.matchMedia?.('(pointer: coarse)').matches === true;
  return lowCoreCount || lowMemory || touchDevice;
};

class SceneErrorBoundary extends Component<
  {
    children: ReactNode;
    mode: OriginalMode;
    onError?: (error: Error, info: ErrorInfo) => void;
    onRetry?: () => void;
    onFallback?: () => void;
  },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(
      `Echora ${this.props.mode} visualizer scene failed.`,
      error,
      info,
    );
    this.props.onError?.(error, info);
  }
  render() {
    if (this.state.failed) {
      return (
        <div className="flex h-full items-center justify-center bg-[#07090e] p-6 text-center text-sm text-slate-300">
          <div className="max-w-sm space-y-3">
            <p className="font-semibold text-white">
              {i18n.t('player.sceneLoadFailed', { mode: this.props.mode })}
            </p>
            <p className="text-xs leading-5 text-slate-400">
              {i18n.t('player.sceneFallbackCopy')}
            </p>
            <div className="flex justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  this.setState({ failed: false });
                  this.props.onRetry?.();
                }}
                className="rounded-xl border border-[#62f5c4]/30 bg-[#62f5c4]/10 px-3 py-2 text-xs font-bold text-[#b8ffe2] hover:bg-[#62f5c4]/20"
              >
                {i18n.t('player.retryScene', { mode: this.props.mode })}
              </button>
              {this.props.mode !== "classic" && (
                <button
                  type="button"
                  onClick={this.props.onFallback}
                  className="rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/15"
                >
                  {i18n.t('player.switchToClassic')}
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function OriginalFoliaVisualizerStage({
  lines,
  activeLineIndex,
  displayedTime,
  isPlaying = false,
  theme,
  visualizerMode = "classic",
  coverUrl,
  songTitle,
  songArtist,
  seed,
  onSeekLine,
  onResyncLine,
  audioBands,
  backgroundMode = "latent",
  latentColor = null,
  visualizerTunings,
  isPlayerChromeHidden = false,
  settingsOpen = false,
  timeProvider,
}: Props) {
  useEffect(() => {
    // Do not make the active player compete with downloads, module parsing, and
    // Pixi/Three initialization on phones or low-end laptops. Those chunks can
    // load on demand when the user actually switches visualizers.
    if (!shouldSkipStagePrefetch()) scheduleStagePrefetch();
  }, []);
  const safeDisplayedTime =
    Number.isFinite(displayedTime) && displayedTime >= 0 ? displayedTime : 0;
  const currentTime = useMotionValue(safeDisplayedTime);
  const audioPower = useMotionValue(isPlaying ? 200 : 0);
  const bass = useMotionValue(0);
  const lowMid = useMotionValue(0);
  const mid = useMotionValue(0);
  const vocal = useMotionValue(0);
  const treble = useMotionValue(0);
  const mode = (
    MODES.includes(visualizerMode as OriginalMode) ? visualizerMode : "classic"
  ) as OriginalMode;
  // Echora stores lyric timestamps in milliseconds; Folia's renderer contract
  // is seconds. Passing the values through unchanged makes every animation
  // enter/exit phase drift by 1000x.
  const originalLines = useMemo(
    () =>
      lines.map((line) => ({
        ...line,
        startTime: Number.isFinite(line.startTime) ? line.startTime / 1000 : 0,
        endTime: Number.isFinite(line.endTime) ? line.endTime / 1000 : 0,
        words: (line.words || []).map((word) => ({
          ...word,
          startTime: Number.isFinite(word.startTime)
            ? word.startTime / 1000
            : 0,
          endTime: Number.isFinite(word.endTime) ? word.endTime / 1000 : 0,
          syllables: word.syllables?.map((syllable) => ({
            ...syllable,
            startTime: syllable.startTime / 1000,
            endTime: syllable.endTime / 1000,
          })),
        })),
      })),
    [lines],
  );
  const originalTheme = useMemo(() => toOriginalTheme(theme), [theme]);
  const bands = useMemo(
    () => ({ bass, lowMid, mid, vocal, treble }),
    [bass, lowMid, mid, vocal, treble],
  );
  useEffect(() => {
    installStageProbeGlobals();
  }, []);

  // The stage's instrument cluster: it samples the main thread while a stage is mounted and labels
  // the session with the mode, so "which stage stutters, and on which device" is a measurement
  // rather than an impression. Everything here is a no-op unless the probe is switched on
  // (see utils/stageProbe.ts).
  useEffect(() => {
    beginStageProbe(mode);
    return () => endStageProbe();
  }, [mode]);

  const playingRef = useRef(isPlaying);
  const timeRef = useRef(safeDisplayedTime);
  const fallbackBandsRef = useRef(audioBands);
  const timeProviderRef = useRef(timeProvider);
  playingRef.current = isPlaying;
  timeRef.current = safeDisplayedTime;
  timeProviderRef.current = timeProvider;
  fallbackBandsRef.current = audioBands;

  // Paused, the frame loop below does not run, so a seek (or a lyrics-offset nudge) would leave the
  // visualizer on the old time. Write the prop through instead; playing, the loop owns the value.
  useEffect(() => {
    if (!isPlaying) currentTime.set(safeDisplayedTime);
  }, [currentTime, isPlaying, safeDisplayedTime]);

  // Stable stand-ins for the host's callbacks: the player recreates them on every render.
  const onSeekLineRef = useRef(onSeekLine);
  const onResyncLineRef = useRef(onResyncLine);
  onSeekLineRef.current = onSeekLine;
  onResyncLineRef.current = onResyncLine;
  const handleSeekLine = useCallback((time: number) => onSeekLineRef.current?.(time), []);
  const handleResyncLine = useCallback((time: number) => onResyncLineRef.current?.(time), []);

  useEffect(() => {
    const toMotionBandValue = (value: number) => {
      const safeValue = Number.isFinite(value) ? Math.max(0, value) : 0;
      return Math.min(255, safeValue <= 1 ? safeValue * 255 : safeValue);
    };

    let frame = 0;
    const tick = () => {
      // The stage used to keep sampling audio and writing all five MotionValues
      // forever, including while paused. That loop ran alongside every scene's
      // own renderer and was especially expensive on mobile.
      if (!playingRef.current) {
        frame = 0;
        return;
      }

      const playing = playingRef.current;
      // The provider is the 60 Hz clock when the host has one (the player reads the <audio>
      // element and applies the lyrics offset; the OBS overlay extrapolates its relay clock). The
      // prop below only moves when React re-renders it, which for local playback rides
      // `timeupdate` at ~4 Hz - fine as a fallback for a remote source, too coarse to animate
      // glyphs from.
      // A provider that answers null means "no opinion this frame", so fall through to the prop.
      const provided = timeProviderRef.current ? timeProviderRef.current() : null;
      const time = provided ?? timeRef.current;
      const levels = resolveStageAudioBands({
        isPlaying: playing,
        displayedTime: time,
        liveBands: sampleLocalAudioBands(playing),
        fallbackBands: fallbackBandsRef.current,
      });
      bass.set(toMotionBandValue(levels.bass));
      lowMid.set(toMotionBandValue(levels.lowMid));
      mid.set(toMotionBandValue(levels.mid));
      vocal.set(toMotionBandValue(levels.vocal));
      treble.set(toMotionBandValue(levels.treble));
      currentTime.set(time);
      audioPower.set(playing ? 70 + levels.bass * 150 + levels.mid * 40 : 0);
      frame = window.requestAnimationFrame(tick);
    };

    if (isPlaying) {
      frame = window.requestAnimationFrame(tick);
    } else {
      bass.set(0);
      lowMid.set(0);
      mid.set(0);
      vocal.set(0);
      treble.set(0);
      audioPower.set(0);
    }

    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame);
    };
  }, [audioPower, bass, currentTime, isPlaying, lowMid, mid, treble, vocal]);

  // The visualizer element is memoised, and this is the main thing keeping a stage smooth.
  //
  // This component re-renders on every clock tick: the player passes `displayedTime` as a number and
  // re-renders the whole page on every store write (YouTube Music writes the clock every 50 ms, local
  // and demo playback every 100 ms). Every visualizer already reads time from the `currentTime`
  // MotionValue the loop above writes, as upstream Folia does - upstream's player never re-renders the
  // stage for a tick. Rebuilding the element each time re-rendered the whole mode 10-20 times a
  // second anyway, which for 镜台 (diorama) means reconciling its React Three Fiber scene - a mesh
  // per lyric unit - on the main thread the WebGL frames share. An identical element lets React skip
  // the subtree; it now re-renders when something it shows actually changed (the line, the lyrics,
  // the theme, a tuning).
  const currentLineIndex = Math.max(
    0,
    Math.min(activeLineIndex, Math.max(0, originalLines.length - 1)),
  );
  // Latent reads its colour from `latent.tuning`; every other field stays at upstream's default.
  const background = useMemo(() => ({
    mode: backgroundMode as any,
    ...(latentColor
      ? { latent: { tuning: { ...DEFAULT_LATENT_BACKGROUND_TUNING, colorSource: 'custom' as const, customColor: latentColor } } }
      : {}),
  }), [backgroundMode, latentColor]);
  const songSeed = seed ?? (songTitle || songArtist ? `${songTitle ?? ''}|${songArtist ?? ''}` : undefined);
  const hasSeekLine = Boolean(onSeekLine);
  const hasResyncLine = Boolean(onResyncLine);
  const visualizer = useMemo(() => (
    <OriginalVisualizerRenderer
      mode={mode}
      currentTime={currentTime}
      currentLineIndex={currentLineIndex}
      lines={originalLines}
      theme={originalTheme}
      subtitleTheme={originalTheme}
      audioPower={audioPower}
      audioBands={bands}
      background={background}
      visualizerTunings={visualizerTunings as any}
      showText
      songTitle={songTitle}
      songArtist={songArtist}
      seed={songSeed}
      coverUrl={coverUrl}
      paused={!isPlaying}
      isPlayerChromeHidden={isPlayerChromeHidden}
      onLyricLineSeek={hasSeekLine ? handleSeekLine : undefined}
      onLyricLineResync={hasResyncLine ? handleResyncLine : undefined}
      lyricsFontScale={1}
      subtitleFontScale={1}
      visualizerOpacity={1}
    />
  ), [
    audioPower,
    background,
    bands,
    coverUrl,
    currentLineIndex,
    currentTime,
    handleResyncLine,
    handleSeekLine,
    hasResyncLine,
    hasSeekLine,
    isPlayerChromeHidden,
    isPlaying,
    mode,
    originalLines,
    originalTheme,
    songArtist,
    songSeed,
    songTitle,
    visualizerTunings,
  ]);

  return (
    <div
      className="relative h-full min-h-0 w-full overflow-hidden"
      data-settings-open={settingsOpen ? "true" : undefined}
    >
      <SceneErrorBoundary
        key={mode}
        mode={mode}
        onError={(error) =>
          console.error(`Echora visualizer error in ${mode}:`, error)
        }
        onRetry={() => currentTime.set(safeDisplayedTime)}
        onFallback={() =>
          window.dispatchEvent(
            new CustomEvent("echora:visualizer-fallback", { detail: { mode } }),
          )
        }
      >
        {visualizer}
      </SceneErrorBoundary>
    </div>
  );
}
