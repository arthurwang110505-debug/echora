import { describe, expect, it } from 'vitest';
import { shouldResetSearchOnSourceChange } from './sourceState';

describe('shouldResetSearchOnSourceChange', () => {
  it('resets a query when the active source changes', () => {
    expect(shouldResetSearchOnSourceChange('ytmusic', 'local')).toBe(true);
    expect(shouldResetSearchOnSourceChange('local', 'spotify')).toBe(true);
  });

  it('keeps a query when the same source is selected again', () => {
    expect(shouldResetSearchOnSourceChange('local', 'local')).toBe(false);
    expect(shouldResetSearchOnSourceChange('ytmusic', 'ytmusic')).toBe(false);
  });
});

describe('the YouTube link source', () => {
  it('is a valid ?source= value', async () => {
    const { isSourceId } = await import('./sourceState');
    expect(isSourceId('link')).toBe(true);
    expect(isSourceId('ytmusic')).toBe(true);
    expect(isSourceId('youtube')).toBe(false);
    expect(isSourceId(null)).toBe(false);
  });

  it('stays open while a pasted (ytmusic) song plays', async () => {
    const { sourceIdAfterPlay } = await import('./sourceState');
    expect(sourceIdAfterPlay('link', 'ytmusic')).toBe('link');
    // Anything else still moves the switcher to the song's own source.
    expect(sourceIdAfterPlay('link', 'local')).toBe('local');
    expect(sourceIdAfterPlay('ytmusic', 'ytmusic')).toBe('ytmusic');
    expect(sourceIdAfterPlay('local', 'ytmusic')).toBe('ytmusic');
  });
});
