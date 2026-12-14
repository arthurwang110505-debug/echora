import type { CSSProperties } from 'react';
import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { resolveStageAudioBands, visualizerEnergy } from '../playback/audioBands';
import { sampleLocalAudioBands } from '../playback/localAudioAnalyser';
import {
  buildSoundscapeSpectrum,
  buildWaveformPaths,
  followAverage,
  nextBeatPulse,
  smoothAudioBands,
  SOUNDSCAPE_HALO_BARS,
  SOUNDSCAPE_RESTING_BANDS,
  SOUNDSCAPE_WAVE_SAMPLES,
} from '../playback/soundscapeMotion';
import { CoverImage } from './LoadingSkeletons';

type SoundscapeTheme = {
  backgroundColor?: string;
  primaryColor?: string;
  accentColor?: string;
  secondaryColor?: string;
};

interface Props {
  coverUrl?: string;
  songTitle: string;
  songArtist: string;
  displayedTime: number;
  /** Track length in seconds. When known, a hairline at the foot of the stage follows it. */
  duration?: number;
  isPlaying: boolean;
  theme: SoundscapeTheme;
}

type CustomStyle = CSSProperties & Record<`--${string}`, string | number>;

const HALO_BARS = Array.from({ length: SOUNDSCAPE_HALO_BARS }, (_, index) => ({
  angle: `${((index * 360) / SOUNDSCAPE_HALO_BARS).toFixed(3)}deg`,
  // A few bars pick up the neighbouring hues so the ring is not a single flat colour.
  tone: index % 11 === 0 ? 'primary' : index % 4 === 0 ? 'secondary' : 'accent',
}));

// Deterministic dust: the same 34 motes on the server and in the browser, so hydration never
// rearranges the scene. Depth comes from three independent knobs (size, blur, speed).
const MOTES = Array.from({ length: 34 }, (_, index) => {
  const random = (offset: number) => {
    const value = Math.sin(index * 12.9898 + offset * 78.233) * 43758.5453;
    return value - Math.floor(value);
  };
  const depth = random(4);
  return {
    style: {
      '--mote-x': `${(random(1) * 94 + 3).toFixed(2)}%`,
      '--mote-y': `${(random(2) * 88 + 6).toFixed(2)}%`,
      '--mote-size': `${(1.4 + depth * 2.6).toFixed(2)}px`,
      '--mote-opacity': (0.18 + random(3) * 0.5).toFixed(2),
      '--mote-blur': `${(depth > 0.66 ? 1.2 : depth > 0.33 ? 0.5 : 0).toFixed(2)}px`,
      '--mote-duration': `${(9 + random(5) * 12).toFixed(2)}s`,
      '--mote-delay': `${(-random(6) * 16).toFixed(2)}s`,
    } as CustomStyle,
  };
});

const RESTING_HALO = buildSoundscapeSpectrum({
  bands: SOUNDSCAPE_RESTING_BANDS,
  time: 0,
  barCount: SOUNDSCAPE_HALO_BARS,
  symmetric: true,
  isPlaying: false,
});

const RESTING_WAVE = buildWaveformPaths({
  values: buildSoundscapeSpectrum({
    bands: SOUNDSCAPE_RESTING_BANDS,
    time: 0,
    barCount: SOUNDSCAPE_WAVE_SAMPLES,
    isPlaying: false,
  }),
});

const clampRatio = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

// Mirrors the CSS motion policy: `data-motion` is the explicit choice (ThemeProvider writes it),
// and before that attribute lands - effects run child-first, so the stage's loop starts first -
// the OS preference is the fallback. Without the fallback a reduce-motion user would get a full
// 60 fps scene while the CSS around it was frozen.
let reduceMotionQuery: MediaQueryList | null | undefined;
const prefersReducedMotion = () => {
  if (typeof document === 'undefined') return true;
  const policy = document.documentElement.dataset.motion;
  if (policy === 'reduced') return true;
  if (policy === 'full') return false;
  if (reduceMotionQuery === undefined) {
    reduceMotionQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
  }
  return reduceMotionQuery?.matches === true;
};

export default function LyriclessSoundscapeStage({
  coverUrl,
  songTitle,
  songArtist,
  displayedTime,
  duration,
  isPlaying,
  theme,
}: Props) {
  const { t } = useTranslation();
  const stageRef = useRef<HTMLElement | null>(null);
  const haloBarRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const waveLineRef = useRef<SVGPathElement | null>(null);
  const waveFillRef = useRef<SVGPathElement | null>(null);
  const progressFillRef = useRef<HTMLSpanElement | null>(null);

  // What the animation loop reads. Held in a ref so the ~4 Hz `displayedTime` prop churn never
  // restarts (or interrupts) the 60 fps loop - the loop re-anchors its own clock instead.
  const live = useRef({ displayedTime, isPlaying, duration });
  live.current = { displayedTime, isPlaying, duration };

  const accent = theme.accentColor || '#62f5c4';
  const primary = theme.primaryColor || '#6366f1';
  const secondary = theme.secondaryColor || '#22d3ee';
  const background = theme.backgroundColor || '#07090e';
  const knownDuration = typeof duration === 'number' && duration > 0 ? duration : 0;

  const rootStyle: CustomStyle = {
    '--soundscape-accent': accent,
    '--soundscape-primary': primary,
    '--soundscape-secondary': secondary,
    '--soundscape-beat': 0,
    '--soundscape-energy': 0,
    '--soundscape-bg': background,
    backgroundColor: background,
  };

  const halo = useMemo(() => HALO_BARS.map((bar, index) => (
    <span key={index} className="soundscape-halo-slot" style={{ '--angle': bar.angle } as CustomStyle} aria-hidden="true">
      <span
        ref={element => { haloBarRefs.current[index] = element; }}
        className={`soundscape-halo-bar soundscape-halo-bar--${bar.tone}`}
        style={{ '--v': RESTING_HALO[index] } as CustomStyle}
      />
    </span>
  )), []);

  const motes = useMemo(() => MOTES.map((mote, index) => (
    <span key={index} className="soundscape-mote" style={mote.style} aria-hidden="true" />
  )), []);

  // One loop for the whole scene. It extrapolates a 60 Hz clock from the coarse time prop (the
  // player only re-renders on ~4-10 Hz store writes), samples the local analyser itself, and
  // writes the results straight to CSS custom properties / SVG paths - no React re-render per
  // frame. Paused or reduced-motion stages paint a single resting frame and stop.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const stage = stageRef.current;
    if (!stage) return;

    const setNumber = (name: string, value: number) => stage.style.setProperty(name, value.toFixed(3));

    const paintResting = () => {
      setNumber('--soundscape-beat', 0);
      setNumber('--soundscape-energy', 0);
      haloBarRefs.current.forEach((bar, index) => {
        bar?.style.setProperty('--v', (RESTING_HALO[index] ?? RESTING_HALO[0]).toFixed(3));
      });
      waveLineRef.current?.setAttribute('d', RESTING_WAVE.line);
      waveFillRef.current?.setAttribute('d', RESTING_WAVE.fill);
      const { displayedTime: currentTime, duration: total } = live.current;
      if (total && total > 0) {
        progressFillRef.current?.style.setProperty('transform', `scaleX(${clampRatio(currentTime / total).toFixed(4)})`);
      }
    };

    if (!isPlaying) {
      paintResting();
      return;
    }

    let frame = 0;
    let lastStamp = performance.now();
    let anchorTime = live.current.displayedTime;
    let anchorStamp = lastStamp;
    let lastPropTime = anchorTime;
    let smoothed = { ...SOUNDSCAPE_RESTING_BANDS };
    let bassAverage = 0.22;
    let pulse = 0;
    let restingPainted = false;

    const tick = (now: number) => {
      const delta = Math.min(0.1, Math.max(0, (now - lastStamp) / 1000));
      lastStamp = now;
      const current = live.current;

      // Motion preference can flip while the stage is mounted (Settings, OS toggle), so it is
      // re-read every frame instead of being captured once at mount.
      if (prefersReducedMotion()) {
        if (!restingPainted) {
          paintResting();
          restingPainted = true;
        }
        frame = window.requestAnimationFrame(tick);
        return;
      }
      restingPainted = false;

      if (current.displayedTime !== lastPropTime) {
        lastPropTime = current.displayedTime;
        anchorTime = current.displayedTime;
        anchorStamp = now;
      }
      const time = anchorTime + (now - anchorStamp) / 1000;

      const target = resolveStageAudioBands({
        isPlaying: true,
        displayedTime: time,
        liveBands: sampleLocalAudioBands(true),
      });
      smoothed = smoothAudioBands(smoothed, target, delta);
      bassAverage = followAverage(bassAverage, smoothed.bass, delta);
      pulse = nextBeatPulse(pulse, smoothed.bass, bassAverage, delta);

      setNumber('--soundscape-beat', pulse);
      setNumber('--soundscape-energy', Math.min(1, visualizerEnergy(smoothed) * 1.7));

      const haloValues = buildSoundscapeSpectrum({
        bands: smoothed,
        time,
        barCount: SOUNDSCAPE_HALO_BARS,
        symmetric: true,
      });
      for (let index = 0; index < haloValues.length; index += 1) {
        haloBarRefs.current[index]?.style.setProperty('--v', haloValues[index].toFixed(3));
      }

      // The ribbon reads the same bands at a slower phase, so the halo and the waveform never
      // look like two copies of one image.
      const waveValues = buildSoundscapeSpectrum({
        bands: smoothed,
        time: time * 0.85,
        barCount: SOUNDSCAPE_WAVE_SAMPLES,
      });
      const paths = buildWaveformPaths({ values: waveValues });
      waveLineRef.current?.setAttribute('d', paths.line);
      waveFillRef.current?.setAttribute('d', paths.fill);

      if (current.duration && current.duration > 0) {
        progressFillRef.current?.style.setProperty('transform', `scaleX(${clampRatio(time / current.duration).toFixed(4)})`);
      }

      frame = window.requestAnimationFrame(tick);
    };

    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [isPlaying]);

  // Pointer parallax: the sleeve turns a few degrees toward the cursor. Mouse-only (a touch
  // pointer would drag it), rAF-throttled, and inert under reduced motion.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const stage = stageRef.current;
    if (!stage) return;
    if (typeof window.matchMedia !== 'function') return;
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;

    let frame = 0;
    let nextX = 0;
    let nextY = 0;
    const flush = () => {
      frame = 0;
      stage.style.setProperty('--soundscape-pointer-x', nextX.toFixed(3));
      stage.style.setProperty('--soundscape-pointer-y', nextY.toFixed(3));
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(flush);
    };
    const handleMove = (event: PointerEvent) => {
      if (prefersReducedMotion()) return;
      const rect = stage.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      nextX = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1));
      nextY = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height) * 2 - 1));
      schedule();
    };
    const handleLeave = () => {
      nextX = 0;
      nextY = 0;
      schedule();
    };

    stage.addEventListener('pointermove', handleMove, { passive: true });
    stage.addEventListener('pointerleave', handleLeave);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      stage.removeEventListener('pointermove', handleMove);
      stage.removeEventListener('pointerleave', handleLeave);
    };
  }, []);

  return (
    <section
      ref={stageRef}
      className={`soundscape-stage ${isPlaying ? 'soundscape-is-playing' : 'soundscape-is-paused'}`}
      style={rootStyle}
      aria-label={t('player.soundscapeStageAria', { title: songTitle })}
    >
      <div className="soundscape-backdrop" aria-hidden="true">
        {coverUrl && <img src={coverUrl} alt="" className="soundscape-backdrop-art" />}
        <div className="soundscape-wash" />
        <div className="soundscape-aurora soundscape-aurora-a" />
        <div className="soundscape-aurora soundscape-aurora-b" />
        <div className="soundscape-vignette" />
        <div className="soundscape-grain" />
      </div>

      <div className="soundscape-dust" aria-hidden="true">{motes}</div>

      <div className="soundscape-content">
        <p className="soundscape-kicker">
          <span className="soundscape-kicker-dot" aria-hidden="true" />
          <span className="soundscape-kicker-label">Echora Soundscape</span>
          <span className="soundscape-kicker-divider" aria-hidden="true" />
          {t('player.soundscapeNoLyrics')}
        </p>

        <div className="soundscape-artwork-shell">
          <div className="soundscape-halo" aria-hidden="true">{halo}</div>
          <span className="soundscape-orbit soundscape-orbit-outer" aria-hidden="true" />
          <span className="soundscape-orbit soundscape-orbit-inner" aria-hidden="true" />
          <span className="soundscape-orbit-arc" aria-hidden="true" />
          <div className="soundscape-tilt">
            <div className="soundscape-float">
              <div className="soundscape-artwork-frame">
                {coverUrl
                  ? <CoverImage src={coverUrl} alt={t('player.coverAlt', { title: songTitle })} wrapperClassName="echora-soundscape-artwork-media" className="soundscape-artwork" />
                  : <div className="soundscape-artwork-fallback">E</div>}
                <span className="soundscape-artwork-shine" aria-hidden="true" />
              </div>
            </div>
          </div>
          <span className="soundscape-floor-glow" aria-hidden="true" />
        </div>

        <div className="soundscape-copy">
          <p className="soundscape-eyebrow">{t('player.soundscapeEyebrow')}</p>
          <h2>{songTitle}</h2>
          <p>{songArtist}</p>
        </div>

        <div
          className="soundscape-waveform"
          role="img"
          aria-label={isPlaying ? t('player.soundscapePulsing') : t('player.soundscapePaused')}
        >
          <span className="soundscape-wave-axis" aria-hidden="true" />
          <svg viewBox="0 0 1000 120" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            <defs>
              <linearGradient id="soundscape-wave-gradient" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="var(--soundscape-secondary)" stopOpacity="0.04" />
                <stop offset="48%" stopColor="var(--soundscape-accent)" stopOpacity="0.3" />
                <stop offset="100%" stopColor="var(--soundscape-secondary)" stopOpacity="0.04" />
              </linearGradient>
            </defs>
            <path ref={waveFillRef} className="soundscape-wave-fill" d={RESTING_WAVE.fill} />
            <path ref={waveLineRef} className="soundscape-wave-line" d={RESTING_WAVE.line} />
          </svg>
        </div>

        <p className="soundscape-status">
          {isPlaying ? t('player.soundscapePlaying') : t('player.soundscapePrompt')}
        </p>
      </div>

      {knownDuration > 0 && (
        <span className="soundscape-progress" aria-hidden="true">
          <span
            ref={progressFillRef}
            className="soundscape-progress-fill"
            style={{ transform: `scaleX(${clampRatio(displayedTime / knownDuration).toFixed(4)})` }}
          />
        </span>
      )}
    </section>
  );
}
