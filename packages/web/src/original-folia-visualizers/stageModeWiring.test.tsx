// @vitest-environment jsdom
//
// Guards the seam between the two place's a mode can be listed: the stage picker
// (`VISUALIZER_OPTIONS`, which the player chrome, the side panel, the quick-tuning panel and the
// landing page all render) and the registry (whose glob decides whether a mode actually exists).
// They disagree silently - `OriginalFoliaVisualizerStage` falls back to `classic` and
// `getVisualizerRegistryEntry` falls back to `classic` - so a mode added to one list and not the
// other looks like "the picker does nothing" rather than an error.
//
// This file sits in the visualizer tree (outside the main tsconfig) because it imports the
// registry; `scripts/check-visualizer-types.mjs` type-checks it.
import { motionValue } from 'framer-motion';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Theme } from '../types';
import { VISUALIZER_OPTIONS } from '../components/player/panel/stageOptions';
import type { VisualizerSharedProps } from './definition';
import VisualizerLumiere from './lumiere/VisualizerLumiere';
import { VISUALIZER_REGISTRY, getVisualizerRegistryEntry, hasVisualizerMode } from './registry';
import { getVisualizerTuningModes } from './tuningRegistry';
import VisualizerTempera from './tempera/VisualizerTempera';

const THEME: Theme = {
    name: 'spec',
    backgroundColor: '#07090e',
    primaryColor: '#e8c88a',
    accentColor: '#62f5c4',
    secondaryColor: '#2f6f8f',
    fontStyle: 'sans',
    animationIntensity: 'calm',
};

const props: VisualizerSharedProps = {
    currentTime: motionValue(3),
    currentLineIndex: 0,
    lines: [
        { fullText: 'Walking through the quiet street', startTime: 1, endTime: 5, words: [] },
        { fullText: 'the lights come on one by one', startTime: 5, endTime: 10, words: [] },
    ],
    theme: THEME,
    audioPower: motionValue(0.4),
    audioBands: {
        bass: motionValue(0.5),
        lowMid: motionValue(0.4),
        mid: motionValue(0.3),
        vocal: motionValue(0.2),
        treble: motionValue(0.1),
    },
};

describe('visualizer modes', () => {
    it('lists exactly the modes the registry can render', () => {
        const picker = VISUALIZER_OPTIONS.map(option => option.value);
        const registered = VISUALIZER_REGISTRY.map(entry => entry.mode);

        expect(new Set(picker).size, 'the picker lists a mode twice').toBe(picker.length);
        expect([...picker].sort()).toEqual([...registered].sort());
        for (const mode of picker) expect(hasVisualizerMode(mode), `${mode} is not registered`).toBe(true);
    });

    it('admits every registered mode into the stage whitelist', async () => {
        // `OriginalFoliaVisualizerStage` keeps its own `MODES` list and silently rewrites anything
        // it does not recognise to "classic". That list is what the player actually renders from,
        // so a mode can be listed in the picker, registered, tested - and still never appear:
        // selecting it just draws classic. The island shipped like that and read as "the feature
        // is broken". A source-level assertion is the only way to catch it here, because the list
        // is a module constant and the component needs a whole player to mount.
        const source = readFileSync(
            path.resolve(process.cwd(), 'src/components/OriginalFoliaVisualizerStage.tsx'),
            'utf8',
        );
        const listMatch = source.match(/const MODES: OriginalMode\[\] = \[([\s\S]*?)\];/);
        expect(listMatch, 'the stage MODES list moved or was renamed').not.toBeNull();
        const admitted = [...listMatch![1].matchAll(/"([a-z]+)"/g)].map(match => match[1]);

        for (const entry of VISUALIZER_REGISTRY) {
            expect(admitted, `${entry.mode} falls back to classic on the stage`).toContain(entry.mode);
        }
    });

    it('gives every mode its own entry, a label, a seed and a tuning', () => {
        for (const entry of VISUALIZER_REGISTRY) {
            expect(getVisualizerRegistryEntry(entry.mode)).toBe(entry);
            expect(entry.labelKey.length, entry.mode).toBeGreaterThan(0);
            expect(entry.labelFallback.length, entry.mode).toBeGreaterThan(0);
            expect(entry.previewSeed.length, entry.mode).toBeGreaterThan(0);
            // A mode without a tuning adapter silently ignores everything the panel writes for it.
            expect(getVisualizerTuningModes(), `${entry.mode} has no tuning adapter`).toContain(entry.mode);
        }
    });

    it('gives every mode a render function', () => {
        // `VisualizerRenderer` calls `entry.render(props)` unconditionally, and a missing one throws
        // "render is not a function" inside the stage's error boundary, so the mode shows the
        // "scene failed" screen instead of rendering - the mode looks broken without any list
        // disagreement to catch. The sonnet entry shipped like that (its `render` line was lost).
        for (const entry of VISUALIZER_REGISTRY) {
            expect(typeof entry.render, `${entry.mode} entry has no render function`).toBe('function');
        }
    });

    it('sorts the registry by `order`, which the picker deliberately does not follow', () => {
        // `order` is upstream's own cross-mode ordering (it drives the playground's list, and the
        // two ported modes keep their upstream slots: tempera 20, lumiere 25). The user-facing
        // picker has always been hand-ordered instead, so the two disagree past the sixth entry -
        // recorded here rather than "fixed", because changing it would reshuffle the picker, the
        // arrows and the landing page in one go. What must hold is that `order` sorts the registry.
        const orders = VISUALIZER_REGISTRY.map(entry => entry.order);
        expect([...orders].sort((left, right) => left - right)).toEqual(orders);
        expect(VISUALIZER_REGISTRY.map(entry => entry.mode).slice(0, 6)).toEqual(
            VISUALIZER_OPTIONS.map(option => option.value).slice(0, 6),
        );
    });

    it('renders each ported mode through the shared shell, with no WebGL context', () => {
        // The lazy wrappers the registry renders (see `lazyVisualizer`) resolve to nothing under
        // `renderToStaticMarkup`, so the modes are rendered directly: this is the shell + the
        // subtitle overlay + the lyric state a user sees on the first frame. The Pixi host runs its
        // `create` in an effect, so no renderer and no canvas are involved here.
        for (const [mode, Component] of [['tempera', VisualizerTempera], ['lumiere', VisualizerLumiere]] as const) {
            const markup = renderToStaticMarkup(<Component {...props} showText seed="spec" />);
            // The shared shell, the shared subtitle overlay and the lyric window all ran on the
            // fixture lines: the active line sits in the overlay, whose entrance animation is at
            // `opacity: 0` on the very first frame, and the line after it is already queued.
            expect(markup, mode).toContain('echora-visualizer-subtitle-overlay');
            expect(markup, mode).toContain('the lights come on one by one');
        }
    });
});
