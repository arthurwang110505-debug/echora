import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DEFAULT_SONNET_TUNING } from '../../types';
import type { Line } from '../../types';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../../utils/fontStacks';
import { getLineRenderEndTime } from '../../utils/lyrics/renderHints';
import type { VisualizerSharedProps } from '../definition';
import { useVisualizerPixiHost } from '../pixiRuntimeHost';
import { useVisualizerRuntime } from '../runtime';
import { useVisualizerSongCommit } from '../songHandover';
import { resolveSubtitleFontSizes } from '../subtitleFontSizes';
import VisualizerShell from '../VisualizerShell';
import VisualizerSubtitleOverlay from '../VisualizerSubtitleOverlay';
import type {
    SonnetPixiRuntime,
    SonnetSongContext,
    SonnetSongMetadata,
} from './createSonnetPixiRuntime';
import { compileSonnetProgram } from './sonnetProgram';
import { resolveCompactSonnetTuning, useLatchedStageTier, useStagePerformanceProfile } from '../../utils/stagePerformance';

// src/components/visualizer/sonnet/VisualizerSonnet.tsx
// Mounts the lazily loaded Pixi director while React retains shell and subtitle responsibilities.
//
// Synced with Folia upstream a82d000d: the song on screen comes from `useVisualizerSongCommit`, and a
// track change is handed to the live runtime (`swapSong`: a theme-coloured cover dissolve) instead of
// rebuilding WebGL. Echora keeps its adaptive performance tier and applies the font scale, static
// mode and transparent background in place (see createSonnetPixiRuntime.ts for the full list).
const EMPTY_SONNET_LINES: Line[] = [];

/** No mods in Echora: every Folium tunable reads as 1, the built-in look. */
const NO_SONNET_MODULATION: Record<string, number> = {};

const VisualizerSonnet: React.FC<VisualizerSharedProps> = (props) => {
    const {
        currentTime,
        currentLineIndex,
        lines,
        theme,
        audioPower,
        audioBands,
        showText = true,
        lyricsFontScale = 1,
        staticMode = false,
        paused = false,
        seed = 'sonnet',
        songTitle,
        songArtist,
        songAlbum,
        isPlayerChromeHidden = false,
        hideTranslationSubtitle = false,
        showSubtitleTranslation = true,
        subtitleContentMode,
        subtitleTheme,
        subtitleFontScale,
        subtitleOverlayOpacity,
        subtitleOverlayBackground,
        background,
        sonnetTuning = DEFAULT_SONNET_TUNING,
    } = props;
    const transparentBackground = background?.transparent ?? false;
    const { t } = useTranslation();
    const performanceProfile = useStagePerformanceProfile(paused);
    const performanceTier = performanceProfile.tier;
    // textureResolution decides the renderer's own resolution, so it follows the lowest tier this
    // mount has settled on - a moving renderer height costs a resize plus a scene rebuild, and the
    // adaptive observer must never be able to make the composition oscillate.
    const structuralTier = useLatchedStageTier(performanceTier);
    const effectiveSonnetTuning = useMemo(
        () => resolveCompactSonnetTuning(sonnetTuning, structuralTier),
        [structuralTier, sonnetTuning],
    );
    // Upstream's 'auto' antialiasing: with post-processing the scene is drawn into the filter's own
    // multisampled target, so the canvas does without MSAA. Echora has no global render-quality
    // setting (#929), so the mode is always 'auto' and the render scale always 1.
    const antialiasMode = 'auto' as const;
    const antialias = !effectiveSonnetTuning.postProcessEnabled;
    const hostRef = useRef<HTMLDivElement>(null);
    const pausedRef = useRef(paused);
    pausedRef.current = paused;
    const latestSongMetadataRef = useRef<SonnetSongMetadata>({
        title: songTitle,
        artist: songArtist,
        album: songAlbum,
    });
    latestSongMetadataRef.current = {
        title: songTitle,
        artist: songArtist,
        album: songAlbum,
    };
    const [runtimeFailed, setRuntimeFailed] = useState(false);
    const performanceTierRef = useRef(performanceTier);
    performanceTierRef.current = performanceTier;
    const layoutInputs = { lyricsFontScale, staticMode, transparentBackground };
    const layoutInputsRef = useRef(layoutInputs);
    layoutInputsRef.current = layoutInputs;

    // The song actually on screen. It lags the props across a switch so the scene is never
    // rebuilt against lyrics that have not arrived yet - see songHandover.ts.
    const committedSong = useVisualizerSongCommit({
        seed,
        lines,
        currentTime,
        readyGraceMs: 3000,
    });
    const committedSeed = committedSong.seed;
    const committedLines = committedSong.lines;
    const isInstrumental = committedSong.isInstrumental;

    const virtualLines = useMemo(() => {
        if (!isInstrumental) return EMPTY_SONNET_LINES;
        const generated: Line[] = [];
        for (let i = 0; i < 60; i++) {
            generated.push({
                id: `virtual-staff-${i}`,
                startTime: i * 8,
                endTime: i * 8 + 6,
                fullText: '♪',
                words: [],
                isChorus: false,
            });
        }
        return generated;
    }, [isInstrumental]);

    const programLines = showText
        ? (committedLines.length > 0 ? committedLines : virtualLines)
        : EMPTY_SONNET_LINES;
    const program = useMemo(
        () => compileSonnetProgram(programLines, committedSeed),
        [programLines, committedSeed],
    );
    const { activeLine, recentCompletedLine, nextLines } = useVisualizerRuntime({
        currentTime,
        currentLineIndex,
        lines,
        getLineEndTime: getLineRenderEndTime,
    });

    // Song-scoped inputs, kept as one object so a track change is a single identity change.
    const songContext = useMemo<SonnetSongContext>(
        () => ({ seed: committedSeed, program, theme }),
        [committedSeed, program, theme],
    );
    const tuningRef = useRef(effectiveSonnetTuning);
    tuningRef.current = effectiveSonnetTuning;

    const runtimeRef = useVisualizerPixiHost<SonnetPixiRuntime, SonnetSongContext>({
        hostRef,
        label: 'Sonnet',
        // Only inputs that genuinely need a new WebGL context. The song is handed to the live
        // runtime instead - see SonnetPixiRuntime.swapSong. Of the tuning, only whether the canvas
        // is antialiased (post-processing decides that); everything else goes through setTuning /
        // setLayoutInputs / setPerformanceTier on the live context.
        rebuildKey: [audioBands, audioPower, currentTime, antialias],
        song: songContext,
        create: async (host, song, signal) => {
            const { SonnetPixiRuntime: Runtime } = await import('./createSonnetPixiRuntime');
            const metadata = latestSongMetadataRef.current;
            const layout = layoutInputsRef.current;
            const runtime = await Runtime.create({
                host,
                songSeed: song.seed,
                program: song.program,
                theme: song.theme,
                tuning: tuningRef.current,
                antialias,
                antialiasMode,
                smartBeatEnabled: false,
                currentTime,
                audioPower,
                audioBands,
                lyricsFontScale: layout.lyricsFontScale,
                staticMode: layout.staticMode,
                transparentBackground: layout.transparentBackground,
                paused: pausedRef.current,
                // Keep the complete Sonnet composition on touch viewports;
                // compact mode only reduces renderer work and effect quality.
                performanceTier: performanceTierRef.current,
                songTitle: metadata.title,
                songArtist: metadata.artist,
                songAlbum: metadata.album,
                signal,
                modulation: NO_SONNET_MODULATION,
            });
            // Anything that moved while Pixi was importing or initializing.
            runtime.setSongMetadata(latestSongMetadataRef.current);
            runtime.setTuning(tuningRef.current);
            runtime.setLayoutInputs(layoutInputsRef.current);
            runtime.setPerformanceTier(performanceTierRef.current);
            runtime.setPaused(pausedRef.current);
            return runtime;
        },
        swap: (runtime, song, signal) => runtime.swapSong(song, signal),
        destroy: runtime => runtime.destroy(),
        onFailedChange: setRuntimeFailed,
    });

    // Hot updates: the runtime keeps rendering on the same canvas while these move underneath it.
    useEffect(() => {
        runtimeRef.current?.setTuning(effectiveSonnetTuning);
    }, [effectiveSonnetTuning]);

    useEffect(() => {
        runtimeRef.current?.setLayoutInputs({ lyricsFontScale, staticMode, transparentBackground });
    }, [lyricsFontScale, staticMode, transparentBackground]);

    useEffect(() => {
        runtimeRef.current?.setPerformanceTier(performanceTier);
    }, [performanceTier]);

    useEffect(() => {
        runtimeRef.current?.setSongMetadata(latestSongMetadataRef.current);
    }, [songAlbum, songArtist, songTitle]);

    useEffect(() => {
        runtimeRef.current?.setPaused(paused);
    }, [paused]);

    useEffect(() => currentTime.on('change', () => {
        if (paused) runtimeRef.current?.renderOnce();
    }), [currentTime, paused]);

    const { translationFontSize, upcomingFontSize } = resolveSubtitleFontSizes(lyricsFontScale);
    const fallbackFontFamily = resolveThemeFontStack(theme);
    const fallbackFontWeight = resolveThemeFontWeight(theme, 600);
    const finalLine = lines.at(-1);
    const creditsRecentCompletedLine = recentCompletedLine === finalLine
        ? null
        : recentCompletedLine;

    return (
        <VisualizerShell
            theme={theme}
            audioPower={audioPower}
            audioBands={audioBands}
            sharedProps={props}
            performanceTier={structuralTier}
        >
            <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
                <div ref={hostRef} className="absolute inset-0 z-10" aria-hidden="true" />
                {(runtimeFailed || program.paragraphs.length === 0) && (
                    <div
                        className="absolute inset-0 flex items-center justify-center px-10 text-center transition-opacity duration-300"
                        style={{
                            color: theme.primaryColor,
                            fontFamily: fallbackFontFamily,
                            fontWeight: fallbackFontWeight,
                            fontSize: `clamp(2rem, ${5.4 * lyricsFontScale}vw, 5.6rem)`,
                        }}
                    >
                        {showText && !isInstrumental ? (activeLine?.fullText || t('ui.waitingForMusic')) : null}
                    </div>
                )}
            </div>

            <VisualizerSubtitleOverlay
                showText={showText}
                activeLine={activeLine}
                recentCompletedLine={creditsRecentCompletedLine}
                nextLines={nextLines}
                theme={theme}
                subtitleTheme={subtitleTheme}
                translationFontSize={translationFontSize}
                upcomingFontSize={upcomingFontSize}
                subtitleFontScale={subtitleFontScale}
                subtitleOverlayOpacity={subtitleOverlayOpacity}
                subtitleOverlayBackground={subtitleOverlayBackground}
                isPlayerChromeHidden={isPlayerChromeHidden}
                hideTranslationSubtitle={hideTranslationSubtitle}
                showSubtitleTranslation={showSubtitleTranslation}
                subtitleContentMode={subtitleContentMode}
            />
        </VisualizerShell>
    );
};

export default VisualizerSonnet;
