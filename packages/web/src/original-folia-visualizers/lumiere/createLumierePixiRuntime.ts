// Ported from Project Folia (AGPL-3.0) - https://github.com/chthollyphile/folia-major
// Upstream: src/components/visualizer/createLumierePixiRuntime.ts
//
// Kept deliberately close to upstream: the value is in its measured constants and its ordering
// of work per frame, not in a rewrite. Echora changes are marked with an "Echora note:".
// Copyright (c) 2026 chthollyphile
import type { MotionValue } from 'framer-motion';
import type { Filter } from 'pixi.js';
import type { AudioBands, LumiereTuning, Theme } from '../../types';
import { loadPixi } from '../loadPixi';
import { loseCanvasContext } from '../pixiWebGLContext';
import { createLumiereAudioSampler, type LumiereAudioSampler } from './lumiereAudio';
import { findLumiereParagraphIndexAtTime, type LumiereProgram } from './lumiereProgram';
import {
    resolveLumiereBloomLevelDrop,
    resolveLumiereGraphicsResolution,
    resolveLumiereRenderResolution,
    requiresLumiereSceneRebuild,
    toLumiereSceneTuning,
} from './lumiereRuntimeTuning';
import { resolveLumiereSceneFrames } from './lumiereSceneFrames';
import {
    applyLumiereLayerFrame,
    applyLumiereSceneQuality,
    buildLumiereSceneEntry,
    destroyLumiereSceneEntry,
    type LumiereSceneEntry,
    type LumiereSceneQuality,
} from './lumiereSceneEntry';
import { LumiereCreditsLayer } from './lumiereCreditsLayer';
import { LumiereDarkFieldLayer } from './lumiereDarkField';
import { LumiereSongSwap } from './lumiereSongSwap';
import { preloadLucideIcons } from '../../utils/lucideIconResolver';
import { buildLumiereOverlay } from './overlay';
import { createLightSprites, type LightSprites } from './light/sprites';
import type { LumiereSceneTuning } from './types';

// src/components/visualizer/lumiere/createLumierePixiRuntime.ts
// 繪光的 Pixi 運行時：建一次，換歌就地交接（pixiRuntimeHost.ts）。每幀只讀 currentTime 這個 MotionValue，
// 按 lumiereSceneFrames 決定畫哪幾個段落場景，場景緩存當前段 ±1（同 tempera），一幀最多做一件貴的事
// （建一個場景 / 建片尾卡 / 銷燬一個被換下的場景）。幀率跟隨全侷限幀（Pixi ticker 走被 frameRateLimiter
// 接管的 requestAnimationFrame）。只支持 WebGL：光場、bloom 都是 GLSL。
type PixiModule = typeof import('pixi.js');

export interface LumiereSongMetadata {
    title?: string | null;
    artist?: string | null;
    album?: string | null;
}

/** 一首歌的全部輸入；identity 變了就交給 swapSong。 */
export interface LumiereSongContext {
    /** 曲目身份；只有它變了才是真正的換歌，其餘字段變（主題、歌詞晚到）直接替換。 */
    seed: string | number | undefined;
    program: LumiereProgram;
    theme: Theme;
}

export interface LumiereRuntimeOptions {
    host: HTMLDivElement;
    song: LumiereSongContext;
    tuning: LumiereTuning;
    currentTime: MotionValue<number>;
    audioPower: MotionValue<number>;
    audioBands: AudioBands;
    staticMode: boolean;
    showText: boolean;
    paused: boolean;
    metadata: LumiereSongMetadata;
    signal?: AbortSignal;
}

/** 場景要重建時等多久（滑塊拖動、窗口拖拽縮放時不每幀重建）。 */
const REBUILD_DEBOUNCE_MS = 220;
const MIN_WIDTH = 320;
const MIN_HEIGHT = 240;

export class LumierePixiRuntime {
    private readonly sceneCache = new Map<number, LumiereSceneEntry>();
    /** 換歌時換下來的場景，之後一幀銷燬一個，免得交接那一幀卡住。 */
    private readonly retired: LumiereSceneEntry[] = [];
    private activeIndex = -1;
    private destroyed = false;
    private resizeObserver: ResizeObserver | null = null;
    private width = 0;
    private height = 0;
    private renderResolution = 1;
    private readonly quality: LumiereSceneQuality = {
        bloom: 1, textBloom: 1, graphicsResolution: null, bloomLevelDrop: 0, passthrough: null,
    };
    /** 所有場景共用、就地修改的場景 tuning：每幀現讀的字段改了立刻生效（見 LUMIERE_LIVE_SCENE_KEYS）。 */
    private readonly sceneTuning: LumiereSceneTuning;
    private rebuildTimer: ReturnType<typeof setTimeout> | null = null;
    private rebuildDue = false;
    private readonly songSwap = new LumiereSongSwap<LumiereSongContext, LumiereSceneEntry>({
        stage: song => this.stageSong(song),
        commit: (song, staged) => this.commitSong(song, staged),
        discard: entry => this.destroyEntry(entry),
    });
    private readonly audio: LumiereAudioSampler;
    private readonly audioAt = () => this.audio.frame;

    /** 暗場底：在所有場景與片尾卡之下，不隨段落轉場變（見 lumiereDarkField.ts）。 */
    private darkField!: LumiereDarkFieldLayer;
    private sceneLayer!: import('pixi.js').Container;
    private overlayLayer!: import('pixi.js').Container;
    private credits!: LumiereCreditsLayer;
    private sprites!: LightSprites;
    private passthrough!: Filter;

    private constructor(
        private readonly pixi: PixiModule,
        private readonly options: LumiereRuntimeOptions,
        private readonly app: import('pixi.js').Application,
    ) {
        this.sceneTuning = toLumiereSceneTuning(options.tuning, { showText: options.showText });
        this.audio = createLumiereAudioSampler({ audioPower: options.audioPower, audioBands: options.audioBands });
    }

    static async create(options: LumiereRuntimeOptions) {
        const pixi = await loadPixi();
        // The theme's icons are traced into line art while a scene is assembled, and that step is
        // synchronous. Load their geometry first, here, where we are already waiting: the
        // alternative is a static `import * as LucideIcons` (878 kB of every icon) in every chunk
        // that can build a scene.
        await preloadLucideIcons(options.song.theme.lyricsIcons ?? []);
        const app = new pixi.Application();
        const width = Math.max(options.host.clientWidth, MIN_WIDTH);
        const height = Math.max(options.host.clientHeight, MIN_HEIGHT);
        const resolution = resolveLumiereRenderResolution(window.devicePixelRatio);
        await app.init({
            width,
            height,
            // 畫布透明：folia 的共享背景層要透出來，由運行時的暗場層按暗場強度壓暗。
            backgroundAlpha: 0,
            // 大頭（圖形組）畫進 filter 紋理，MSAA 管不到；只剩畫框細線，不值得整屏多重採樣的解析開銷。
            antialias: false,
            autoDensity: true,
            resolution,
            autoStart: false,
            sharedTicker: false,
            preference: 'webgl',
            powerPreference: 'high-performance',
        });
        if (app.renderer.type !== pixi.RendererType.WEBGL) {
            app.destroy({ removeView: true });
            throw new Error('Lumiere requires WebGL');
        }
        const runtime = new LumierePixiRuntime(pixi, options, app);
        runtime.renderResolution = resolution;
        runtime.sprites = createLightSprites(pixi);
        runtime.passthrough = new pixi.AlphaFilter({ alpha: 1 });
        runtime.quality.passthrough = runtime.passthrough;
        runtime.darkField = new LumiereDarkFieldLayer(pixi);
        runtime.sceneLayer = new pixi.Container();
        // 交叉漸變時兩個段落場景疊放，按段落順序排。
        runtime.sceneLayer.sortableChildren = true;
        runtime.overlayLayer = new pixi.Container();
        runtime.credits = new LumiereCreditsLayer(pixi, runtime.sprites);
        app.stage.addChild(runtime.darkField.view, runtime.sceneLayer, runtime.credits.holder, runtime.overlayLayer);

        if (options.signal?.aborted) {
            runtime.destroy();
            throw new DOMException('Lumiere runtime creation was cancelled', 'AbortError');
        }
        options.host.appendChild(app.canvas);
        app.canvas.style.cssText = 'width:100%;height:100%;display:block';
        runtime.install();
        return runtime;
    }

    private install() {
        this.resizeToHost(true);
        this.app.ticker.add(this.renderFrame);
        this.resizeObserver = new ResizeObserver(() => {
            if (this.destroyed || !this.resizeToHost(false)) return;
            if (this.options.paused) this.renderOnce();
        });
        this.resizeObserver.observe(this.options.host);
        this.renderOnce();
        if (!this.options.paused) this.app.start();
    }

    /** 尺寸沒變返回 false。渲染器立刻跟上，場景（尺寸烘焙在裡面）防抖重建。 */
    private resizeToHost(immediate: boolean) {
        if (this.destroyed) return false;
        const width = Math.max(this.options.host.clientWidth, MIN_WIDTH);
        const height = Math.max(this.options.host.clientHeight, MIN_HEIGHT);
        const resolution = resolveLumiereRenderResolution(window.devicePixelRatio);
        if (width === this.width && height === this.height && resolution === this.renderResolution) return false;
        this.width = width;
        this.height = height;
        this.renderResolution = resolution;
        this.app.renderer.resize(width, height, resolution);
        this.refreshQuality();
        this.drawOverlay();
        if (immediate) this.rebuildDue = true;
        else this.scheduleRebuild();
        return true;
    }

    /** 畫質檔 + 視口 → 圖形組分辨率與 bloom 減級，寫到所有現存場景與片尾卡上。 */
    private refreshQuality() {
        const graphicsResolution = resolveLumiereGraphicsResolution(
            this.width, this.height, this.renderResolution, this.options.tuning.renderQuality,
        );
        this.quality.bloom = this.sceneTuning.bloom;
        this.quality.textBloom = this.sceneTuning.textBloom;
        this.quality.graphicsResolution = graphicsResolution < this.renderResolution ? graphicsResolution : null;
        this.quality.bloomLevelDrop = resolveLumiereBloomLevelDrop(this.renderResolution, graphicsResolution);
        this.sceneCache.forEach(entry => applyLumiereSceneQuality(entry.unit.scene, this.quality));
        if (this.songSwap.staged) applyLumiereSceneQuality(this.songSwap.staged.unit.scene, this.quality);
        this.credits.applyQuality(this.quality);
    }

    private scheduleRebuild() {
        if (this.rebuildTimer !== null) clearTimeout(this.rebuildTimer);
        this.rebuildTimer = setTimeout(() => {
            this.rebuildTimer = null;
            if (this.destroyed) return;
            this.rebuildDue = true;
            if (this.options.paused) this.renderOnce();
        }, REBUILD_DEBOUNCE_MS);
    }

    private drawOverlay() {
        // 畫框是自建 context 的 Graphics，帶 context: true 才會連 GPU 批數據一起放掉（見 lineArt 的 destroy）。
        this.overlayLayer.removeChildren().forEach(child => child.destroy({ children: true, context: true }));
        // 僅顯示歌詞文字時畫框也是裝飾，不畫。
        if (!this.options.tuning.overlayFrame || this.options.tuning.textOnly || this.width === 0) return;
        this.overlayLayer.addChild(buildLumiereOverlay(this.pixi, {
            width: this.width,
            height: this.height,
            theme: this.options.song.theme,
            themeColorMix: this.options.tuning.themeColorMix,
        }));
    }

    private buildEntry(song: LumiereSongContext, index: number) {
        return buildLumiereSceneEntry(this.pixi, {
            width: this.width,
            height: this.height,
            resolution: this.renderResolution,
            program: song.program,
            theme: song.theme,
            tuning: this.sceneTuning,
            sprites: this.sprites,
            audioAt: this.audioAt,
            showText: this.options.showText,
            quality: this.quality,
        }, index);
    }

    private ensureScene(index: number) {
        if (index < 0 || index >= this.options.song.program.paragraphs.length) return null;
        const cached = this.sceneCache.get(index);
        if (cached) return cached;
        const entry = this.buildEntry(this.options.song, index);
        this.sceneCache.set(index, entry);
        this.sceneLayer.addChild(entry.holder);
        return entry;
    }

    private destroyEntry(entry: LumiereSceneEntry) {
        destroyLumiereSceneEntry(entry, this.passthrough);
    }

    private clearScenes() {
        this.sceneCache.forEach(entry => this.destroyEntry(entry));
        this.sceneCache.clear();
        this.activeIndex = -1;
    }

    /**
     * Parks scenes that left the window instead of destroying them here.
     *
     * This runs from the paragraph-change branch, on the same frame that just built the incoming
     * scene. Destroying two paragraphs' display trees at that point put the teardown on the frame
     * that already had the most work to do. `renderFrame` frees one parked entry per idle frame
     * (see the `retired` drain), so the cost moves into frames that have nothing else to do.
     */
    private pruneScenes(index: number, keep: ReadonlySet<number>) {
        this.sceneCache.forEach((entry, sceneIndex) => {
            if (Math.abs(sceneIndex - index) <= 1 || keep.has(sceneIndex)) return;
            this.sceneCache.delete(sceneIndex);
            entry.holder.visible = false;
            this.retired.push(entry);
        });
    }

    private renderFrame = () => {
        if (this.destroyed) return;
        const time = this.options.currentTime.get();
        this.audio.sample(performance.now(), this.options.paused);
        this.songSwap.advance();
        if (this.rebuildDue) {
            this.rebuildDue = false;
            this.songSwap.dropStaged();
            this.clearScenes();
            this.credits.invalidate();
        }
        const { program, theme } = this.options.song;
        // 暗場強度每幀從共享 tuning 現讀：拖滑塊不重建場景；場景還沒建好的第一幀也已經鋪上。
        this.darkField.update(theme, this.sceneTuning.darkField, this.width, this.height);
        const frames = resolveLumiereSceneFrames(program, time, !this.options.staticMode);
        const visible = new Set(frames.layers.map(layer => layer.index));
        let builtThisFrame = false;
        if (frames.activeIndex !== this.activeIndex) {
            this.activeIndex = frames.activeIndex;
            this.pruneScenes(frames.activeIndex, visible);
        }
        frames.layers.forEach(layer => {
            if (!this.sceneCache.has(layer.index)) {
                this.ensureScene(layer.index);
                builtThisFrame = true;
            }
        });

        const creditsFrame = this.credits.resolveFrame(time, program, this.options.metadata);
        if (!builtThisFrame && !this.songSwap.active) {
            // 一幀只做一件貴的事，按優先級：釋放換下的場景 → 預建下一段 → 片尾卡 → 預建上一段。
            const next = frames.activeIndex + 1;
            const previous = frames.activeIndex - 1;
            if (this.retired.length > 0) {
                this.destroyEntry(this.retired.shift()!);
            } else if (next < program.paragraphs.length && !this.sceneCache.has(next)) {
                this.ensureScene(next);
            } else if (this.credits.needsBuild(time, program, this.options.metadata)) {
                this.credits.build(this.creditBuildContext(theme));
            } else if (previous >= 0 && !this.sceneCache.has(previous)) {
                this.ensureScene(previous);
            }
        }
        if (creditsFrame.active && !this.credits.built && this.credits.hasMetadata(this.options.metadata)) {
            this.credits.build(this.creditBuildContext(theme));
        }

        const layerByIndex = new Map(frames.layers.map(layer => [layer.index, layer]));
        const lyricAlpha = creditsFrame.active ? creditsFrame.lyricAlpha : 1;
        const lyricBlur = creditsFrame.active ? creditsFrame.lyricBlur : 0;
        const blurResolution = this.renderResolution * 0.5;
        this.sceneCache.forEach((entry, index) => {
            const layer = layerByIndex.get(index);
            const alpha = (layer?.alpha ?? 0) * lyricAlpha;
            entry.holder.visible = alpha > 0.002;
            if (!entry.holder.visible || !layer) return;
            entry.unit.update(time);
            applyLumiereLayerFrame(this.pixi, entry, {
                alpha,
                scale: layer.scale,
                blur: Math.max(layer.blur, lyricBlur),
            }, blurResolution);
        });
        this.credits.update(time, creditsFrame, this.width, this.height);
    };

    private creditBuildContext(theme: Theme) {
        return {
            width: this.width,
            height: this.height,
            resolution: this.renderResolution,
            theme,
            metadata: this.options.metadata,
            tuning: this.sceneTuning,
            quality: this.quality,
        };
    }

    renderOnce() {
        if (this.destroyed || !this.app.canvas.isConnected) return;
        this.renderFrame();
        if (this.destroyed) return;
        this.app.renderer.render(this.app.stage);
    }

    /**
     * 換歌：新歌當前段落的場景在第一幀建好（舊歌還在畫），第二幀切過去；換下的場景之後一幀銷燬一個。
     * 不是真正的換歌（同一個 seed：主題改了、歌詞晚到）、暫停中、還沒有畫面時直接替換。
     */
    swapSong(next: LumiereSongContext, signal?: AbortSignal): Promise<void> {
        if (this.destroyed) return Promise.resolve();
        if (
            next.seed === this.options.song.seed
            || this.songSwap.active
            || this.width === 0
            || this.sceneCache.size === 0
            || this.options.paused
            || signal?.aborted
        ) {
            this.commitSong(next, null);
            if (this.options.paused) this.renderOnce();
            return Promise.resolve();
        }
        return this.songSwap.begin(next, signal);
    }

    /** 交接的第一幀：離屏建好新歌當前段落的場景（不進緩存，舊歌的場景被換下時它不受影響）。 */
    private stageSong(song: LumiereSongContext) {
        const index = findLumiereParagraphIndexAtTime(song.program, this.options.currentTime.get());
        if (index < 0 || index >= song.program.paragraphs.length) return null;
        const entry = this.buildEntry(song, index);
        entry.holder.visible = false;
        this.sceneLayer.addChild(entry.holder);
        return entry;
    }

    private commitSong(next: LumiereSongContext, staged: LumiereSceneEntry | null) {
        const themeChanged = next.theme !== this.options.song.theme;
        // A new song usually brings a new theme, and a theme brings new icon names. Warm them
        // without blocking the handover: the scenes that need them are built after this returns.
        if (themeChanged) {
            void preloadLucideIcons(next.theme.lyricsIcons ?? []);
        }
        this.options.song = next;
        if (staged) {
            this.sceneCache.forEach(entry => {
                entry.holder.parent?.removeChild(entry.holder);
                this.retired.push(entry);
            });
            this.sceneCache.clear();
            this.sceneCache.set(staged.index, staged);
            this.activeIndex = staged.index;
        } else {
            this.clearScenes();
        }
        this.credits.invalidate();
        if (themeChanged) this.drawOverlay();
    }

    /** 就地應用 tuning：每幀現讀的字段直接改，bloom 強度寫進 filter，烘焙進場景的字段防抖重建。 */
    setTuning(tuning: LumiereTuning) {
        if (this.destroyed || tuning === this.options.tuning) return;
        const previousTuning = this.options.tuning;
        this.options.tuning = tuning;
        this.applySceneTuning();
        if (
            previousTuning.overlayFrame !== tuning.overlayFrame
            || previousTuning.textOnly !== tuning.textOnly
            || previousTuning.themeColorMix !== tuning.themeColorMix
        ) this.drawOverlay();
        if (this.options.paused) this.renderOnce();
    }

    setShowText(showText: boolean) {
        if (this.destroyed || showText === this.options.showText) return;
        this.options.showText = showText;
        this.sceneCache.forEach(entry => {
            entry.unit.scene.text.visible = showText;
        });
        if (this.songSwap.staged) this.songSwap.staged.unit.scene.text.visible = showText;
        this.applySceneTuning();
        if (this.options.paused) this.renderOnce();
    }

    private applySceneTuning() {
        const previous = { ...this.sceneTuning };
        const next = toLumiereSceneTuning(this.options.tuning, { showText: this.options.showText });
        Object.assign(this.sceneTuning, next);
        this.refreshQuality();
        if (requiresLumiereSceneRebuild(previous, next)) this.scheduleRebuild();
    }

    setStaticMode(staticMode: boolean) {
        if (this.destroyed || staticMode === this.options.staticMode) return;
        this.options.staticMode = staticMode;
        if (this.options.paused) this.renderOnce();
    }

    setAudioSources(audioPower: MotionValue<number>, audioBands: AudioBands) {
        this.audio.setSources({ audioPower, audioBands });
    }

    setSongMetadata(metadata: LumiereSongMetadata) {
        if (this.destroyed) return;
        const current = this.options.metadata;
        if (current.title === metadata.title && current.artist === metadata.artist && current.album === metadata.album) return;
        this.options.metadata = { ...metadata };
        this.credits.invalidate();
        if (this.options.paused) this.renderOnce();
    }

    setPaused(paused: boolean) {
        if (this.destroyed) return;
        this.options.paused = paused;
        if (paused) {
            this.app.stop();
            this.renderOnce();
        } else {
            this.app.start();
        }
    }

    destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        // 先放掉等交接的人，否則 pixiRuntimeHost 的 drain 循環會一直停在這個 promise 上。
        this.songSwap.settle(false);
        if (this.rebuildTimer !== null) clearTimeout(this.rebuildTimer);
        this.rebuildTimer = null;
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        this.app.stop();
        this.app.ticker.remove(this.renderFrame);
        this.clearScenes();
        this.retired.forEach(entry => this.destroyEntry(entry));
        this.retired.length = 0;
        this.credits?.destroy();
        this.darkField?.destroy();
        this.overlayLayer?.removeChildren().forEach(child => child.destroy({ children: true, context: true }));
        // 光點紋理與直通 filter 由運行時持有，場景與片尾卡都已銷燬，這裡最後釋放。
        this.sprites?.destroy();
        this.passthrough?.destroy();
        const canvas = this.app.canvas;
        this.app.destroy({ removeView: true }, { children: true });
        // `app.destroy` leaves the GL context alive; release it so mode cycling cannot
        // accumulate contexts until the browser force-loses the oldest (black flash).
        loseCanvasContext(canvas);
    }
}
