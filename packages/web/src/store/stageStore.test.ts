import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('stage preferences', () => {
  beforeEach(() => {
    vi.resetModules();
    const store: Record<string, string> = {};
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store[key] ?? null,
        setItem: (key: string, value: string) => { store[key] = value; },
        removeItem: (key: string) => { delete store[key]; },
      },
    });
  });

  it('remembers the chosen visualizer and per-song lyrics offset', async () => {
    const { useStageStore, songOffsetKey } = await import('./stageStore');
    useStageStore.getState().setActiveVisualizer('cadenza');
    useStageStore.getState().setBackgroundMode('fluid');
    useStageStore.getState().setAutoVisualizer(true);
    useStageStore.getState().setLyricsOffset(songOffsetKey({ source: 'local', id: 'demo-blue-knot' }), -0.5);

    expect(useStageStore.getState().activeVisualizer).toBe('cadenza');
    expect(useStageStore.getState().backgroundMode).toBe('fluid');
    expect(useStageStore.getState().autoVisualizer).toBe(true);
    expect(useStageStore.getState().getLyricsOffset('local:demo-blue-knot')).toBe(-0.5);
    expect(window.localStorage.getItem('echora.stage-prefs')).toContain('cadenza');
    expect(window.localStorage.getItem('echora.lyrics-offsets')).toContain('demo-blue-knot');
  });

  it('stores the Latent colour normalised, ignores unreadable input and returns to the cover', async () => {
    const { useStageStore } = await import('./stageStore');
    expect(useStageStore.getState().latentColor).toBeNull();

    useStageStore.getState().setLatentColor(' f26419 ');
    expect(useStageStore.getState().latentColor).toBe('#F26419');
    expect(JSON.parse(window.localStorage.getItem('echora.stage-prefs')!).latentColor).toBe('#F26419');

    useStageStore.getState().setLatentColor('orange');
    expect(useStageStore.getState().latentColor).toBe('#F26419');

    useStageStore.getState().setLatentColor(null);
    expect(useStageStore.getState().latentColor).toBeNull();
  });

  it('drops a stored Latent colour it cannot parse', async () => {
    window.localStorage.setItem('echora.stage-prefs', JSON.stringify({ latentColor: 'url(javascript:1)' }));
    const { useStageStore } = await import('./stageStore');
    expect(useStageStore.getState().latentColor).toBeNull();
  });
});
