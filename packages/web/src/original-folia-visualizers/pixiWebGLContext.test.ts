import { describe, expect, it, vi } from 'vitest';
import { loseCanvasContext } from './pixiWebGLContext';

describe('loseCanvasContext', () => {
  it('loses the canvas WebGL2 context through the WEBGL_lose_context extension', () => {
    const loseContext = vi.fn();
    const canvas = {
      getContext: vi.fn(() => ({ getExtension: vi.fn(() => ({ loseContext })) })),
    } as never;
    loseCanvasContext(canvas);
    expect(loseContext).toHaveBeenCalledTimes(1);
  });

  it('falls back to webgl and tolerates canvases without a context', () => {
    const loseContext = vi.fn();
    const canvas = {
      getContext: vi.fn((kind: string) => (kind === 'webgl2' ? null : { getExtension: () => ({ loseContext }) })),
    } as never;
    loseCanvasContext(canvas);
    expect(loseContext).toHaveBeenCalledTimes(1);

    expect(() => loseCanvasContext(null)).not.toThrow();
    expect(() => loseCanvasContext(undefined)).not.toThrow();
    expect(() => loseCanvasContext({ getContext: () => null } as never)).not.toThrow();
  });
});
