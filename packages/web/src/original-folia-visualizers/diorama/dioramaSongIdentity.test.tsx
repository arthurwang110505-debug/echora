// @vitest-environment jsdom
//
// 镜台 spawns a new corridor (and flies the camera across to it) when the song changes, and it
// tells a song change from an ordinary re-render by the `seed` prop. Echora's stage used to pass no
// seed at all; the corridor stored `'diorama'` for it and then compared against `undefined`, so every
// re-render counted as a new song. Each lyric line then appended a corridor a whole song further on
// and the camera hard-cut to it - the "the camera just cuts now" bug. These pin the read-head the
// camera is handed: it must stay on the real line number across re-renders, with or without a seed,
// and only a real seed change may start a flight.
//
// This file sits in the visualizer tree (outside the main tsconfig); `scripts/check-visualizer-types.mjs`
// type-checks it.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Line, Theme } from '../../types';

const rig = vi.hoisted(() => ({ calls: [] as Array<{ globalIndex: number; transitionEpoch: number }> }));

vi.mock('@react-three/fiber', () => ({
    Canvas: ({ children }: { children?: React.ReactNode }) => <div data-testid="canvas">{children}</div>,
    useFrame: () => undefined,
}));
vi.mock('./CameraRig', () => ({
    default: (props: { globalIndex: number; transitionEpoch: number }) => {
        rig.calls.push({ globalIndex: props.globalIndex, transitionEpoch: props.transitionEpoch });
        return null;
    },
}));
vi.mock('./DioramaScene', () => ({ default: () => null }));
vi.mock('../VisualizerShell', () => ({ default: ({ children }: { children?: React.ReactNode }) => <div>{children}</div> }));
vi.mock('../VisualizerSubtitleOverlay', () => ({ default: () => null }));

const { default: VisualizerDiorama } = await import('./VisualizerDiorama');

const THEME: Theme = {
    name: 'spec',
    backgroundColor: '#07090e',
    primaryColor: '#e8c88a',
    accentColor: '#62f5c4',
    secondaryColor: '#2f6f8f',
    fontStyle: 'sans',
    animationIntensity: 'normal',
};

const song = (prefix: string, count = 12): Line[] => Array.from({ length: count }, (_, index) => ({
    fullText: `${prefix} line ${index}`,
    startTime: index * 4,
    endTime: index * 4 + 3.5,
    words: [],
}));

const currentTime = motionValue(0);
const audioPower = motionValue(0);
const audioBands = {
    bass: motionValue(0),
    lowMid: motionValue(0),
    mid: motionValue(0),
    vocal: motionValue(0),
    treble: motionValue(0),
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

const render = async (lines: Line[], currentLineIndex: number, seed?: string) => {
    await act(async () => {
        root!.render(
            <VisualizerDiorama
                currentTime={currentTime}
                currentLineIndex={currentLineIndex}
                lines={lines}
                theme={THEME}
                audioPower={audioPower}
                audioBands={audioBands}
                paused
                seed={seed}
            />,
        );
    });
};

const last = () => rig.calls[rig.calls.length - 1];

beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
    rig.calls = [];
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});

afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = null;
    host?.remove();
    host = null;
});

describe('diorama song identity', () => {
    it.each([
        ['without a seed', undefined],
        ['with a seed', 'local:song-a'],
    ])('keeps the camera on the real line across re-renders and line steps (%s)', async (_label, seed) => {
        const lines = song('a');
        await render(lines, 0, seed);
        const opening = last();

        // Re-renders with nothing changed, then ordinary line steps.
        await render(lines, 0, seed);
        await render(lines, 0, seed);
        for (let index = 1; index <= 5; index += 1) await render(lines, index, seed);

        // One corridor: the read-head is the line number past the corridor's start, and no flight.
        expect(last().globalIndex - opening.globalIndex).toBe(5);
        expect(last().transitionEpoch).toBe(opening.transitionEpoch);
        expect(new Set(rig.calls.map(call => call.transitionEpoch))).toEqual(new Set([opening.transitionEpoch]));
    });

    it('starts exactly one flight when the seed changes to another song', async () => {
        await render(song('a'), 3, 'local:song-a');
        const before = last();

        // A new song starts before its first line (the player reports -1), then sings.
        await render(song('b'), -1, 'local:song-b');
        await render(song('b'), -1, 'local:song-b');
        await render(song('b'), 0, 'local:song-b');
        await render(song('b'), 1, 'local:song-b');

        expect(last().transitionEpoch).toBe(before.transitionEpoch + 1);
        // The new corridor follows the old one in the tunnel; the second song's line 1 is one step in.
        expect(last().globalIndex).toBeGreaterThan(before.globalIndex);
        const settled = rig.calls.filter(call => call.transitionEpoch === before.transitionEpoch + 1);
        expect(settled[settled.length - 1].globalIndex - settled[0].globalIndex).toBeLessThanOrEqual(1);
    });
});
