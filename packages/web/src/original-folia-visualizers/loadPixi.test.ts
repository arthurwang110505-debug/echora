// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { loadPixi } from './loadPixi';
import { installPixiFilterPoolCompat } from './pixiFilterPoolCompat';

/**
 * The two things `loadPixi` promises: the fragment precision default is raised to highp *before*
 * anything compiles a shader, and the filter-pool shim only touches the Pixi version it was written
 * for. Both are cheap to assert and expensive to notice by eye (the first paints a black wedge on
 * Linux/NVIDIA, the second corrupts a filter pass).
 *
 * jsdom has no WebGL, so this covers the module-level contract, not a render. Importing `pixi.js`
 * here is deliberate: the point is that the *same* module instance the renderer will use is the one
 * whose default was changed.
 */
describe('loadPixi', () => {
    it('raises the fragment precision default to highp before any renderer exists', async () => {
        const pixi = await loadPixi();
        expect(pixi.GlProgram.defaultOptions.preferredFragmentPrecision).toBe('highp');
    });

    it('returns the shared pixi module instance, not a re-exported copy', async () => {
        const pixi = await loadPixi();
        const direct = await import('pixi.js');
        expect(pixi).toBe(direct);
        // Second call is idempotent: the same module object, still highp.
        await loadPixi();
        expect(pixi.GlProgram.defaultOptions.preferredFragmentPrecision).toBe('highp');
    });

    it('installs the filter-pool shim once, and a second install changes nothing', async () => {
        const pixi = await loadPixi();
        const prototype = pixi.FilterSystem.prototype as unknown as { destroy: unknown };
        // loadPixi has already run the shim: on 8.21.0 it patched the prototype, on any other
        // version it returned at once. Either way, installing again must be a no-op.
        const before = prototype.destroy;
        installPixiFilterPoolCompat(pixi);
        expect(prototype.destroy).toBe(before);
        // `VERSION` is typed as a build-time placeholder, so compare it as a plain string. Echora
        // pins pixi ~8.21.0 together with the Sonnet sync, so the shim is live; its behaviour is
        // covered by pixiFilterPoolCompat.test.ts.
        if ((pixi.VERSION as string) === '8.21.0') {
            expect(String(prototype.destroy)).toContain('_globalFilterBindGroup');
        }
    });
});
