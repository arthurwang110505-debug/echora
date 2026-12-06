import { describe, expect, it, vi } from 'vitest';
import * as pixi from 'pixi.js';
import { AnimatedGraphics } from './sonnetAnimatedGraphics';

// Echora keeps its own AnimatedGraphics (completed commands cached on a static layer, only the
// still-drawing suffix replayed on an active layer), so upstream's single-Graphics tests do not
// apply. What is ported from upstream (75804bfa) is the "same progress, no redraw" short-circuit;
// these cases pin it on Echora's two layers.
const layers = (graphics: AnimatedGraphics) => {
    const [staticLayer, activeLayer] = graphics.display.children as pixi.Graphics[];
    return {
        staticClear: vi.spyOn(staticLayer, 'clear'),
        activeClear: vi.spyOn(activeLayer, 'clear'),
        staticLayer,
        activeLayer,
    };
};

const twoStrokes = () => {
    const graphics = new AnimatedGraphics(pixi);
    graphics.moveTo(0, 0).lineTo(40, 0).stroke({ color: 0xffffff, width: 2 });
    graphics.moveTo(0, 10).lineTo(40, 10).stroke({ color: 0xffffff, width: 2 });
    return graphics;
};

describe('Sonnet AnimatedGraphics.update (Echora)', () => {
    it('redraws for a new progress and not for the same one', () => {
        const graphics = twoStrokes();
        const { activeClear } = layers(graphics);

        graphics.update(0.5);
        graphics.update(0.5);
        expect(activeClear).toHaveBeenCalledTimes(1);

        graphics.update(0.6);
        expect(activeClear).toHaveBeenCalledTimes(2);
    });

    it('stops touching both layers once the shape has fully drawn in', () => {
        const graphics = twoStrokes();
        const { staticClear, activeClear, staticLayer } = layers(graphics);

        graphics.update(1);
        const drawn = staticLayer.context.instructions.length;
        expect(drawn).toBeGreaterThan(0);
        staticClear.mockClear();
        activeClear.mockClear();

        // Progress past the end clamps to the same picture.
        graphics.update(1);
        graphics.update(1.4);
        expect(staticClear).not.toHaveBeenCalled();
        expect(activeClear).not.toHaveBeenCalled();
        expect(staticLayer.context.instructions.length).toBe(drawn);
    });

    it('redraws at the same progress when a command was recorded since', () => {
        const graphics = twoStrokes();
        const { activeClear } = layers(graphics);
        graphics.update(1);
        graphics.moveTo(0, 20).lineTo(40, 20).stroke({ color: 0xffffff, width: 2 });
        graphics.update(1);
        expect(activeClear).toHaveBeenCalledTimes(2);
    });

    it('still rewinds the static layer on a backward seek', () => {
        const graphics = twoStrokes();
        const { staticLayer } = layers(graphics);
        graphics.update(1);
        expect(staticLayer.context.instructions.length).toBeGreaterThan(0);
        graphics.update(0);
        expect(staticLayer.context.instructions.length).toBe(0);
    });
});
