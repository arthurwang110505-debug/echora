import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Playlist, Song } from '@echora/core';
import { finishSpotifyLogin } from '../integrations/spotifyAuth';
import { useSpotifyCredentialStore } from './spotifyCredentialStore';
import { classifyYouTubeFailure, isYouTubeAuthFailure, resolveInitialActiveSource, usePlayerStore } from './playerStore';

vi.mock('../integrations/spotifyAuth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../integrations/spotifyAuth')>();
  return {
    ...actual,
    finishSpotifyLogin: vi.fn(),
  };
});

const musicTrack: Song = {
  id: 'by4SYYWlhEs',
  title: '同步後的歌曲',
  artists: [{ id: 'artist-1', name: '同步歌手' }],
  source: 'ytmusic',
  audioUrl: 'by4SYYWlhEs',
  youtubeVideoKind: 'music',
};

const playlist: Playlist = {
  id: 'yt-playlist-1',
  name: '我的 YouTube 歌單',
  source: 'ytmusic',
  trackCount: 1,
};

afterEach(() => { vi.unstubAllGlobals(); });

beforeEach(() => {
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(),
    localStorage: { getItem: vi.fn().mockReturnValue(null), setItem: vi.fn() },
  });
  vi.stubGlobal('CustomEvent', class {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  });
  usePlayerStore.setState({
    activeSource: 'ytmusic',
    youtubeToken: 'token',
    youtubeConnected: true,
    userPlaylists: [],
    selectedPlaylistId: null,
    loadedPlaylistId: null,
    playlist: [],
    currentSong: null,
    currentLyrics: null,
    isLoadingLyrics: false,
    ytProvider: {
      getUserPlaylists: vi.fn().mockResolvedValue([playlist]),
      getPlaylistTracks: vi.fn().mockResolvedValue([musicTrack]),
      searchTracks: vi.fn(),
    } as any,
  });
});

describe('YouTube playlist loading', () => {
  it('auto-selects and preloads the first synced playlist without autoplay', async () => {
    await usePlayerStore.getState().loadSourcePlaylists();

    const state = usePlayerStore.getState();
    expect(state.selectedPlaylistId).toBe('yt-playlist-1');
    expect(state.loadedPlaylistId).toBe('yt-playlist-1');
    expect(state.playlist).toEqual([musicTrack]);
    expect(state.currentSong).toBeNull();
    expect(state.isSyncingLibrary).toBe(false);
  });

  it('keeps explicit playlist selection autoplay behavior for Library', async () => {
    await usePlayerStore.getState().loadYouTubePlaylist('yt-playlist-1');

    const state = usePlayerStore.getState();
    expect(state.selectedPlaylistId).toBe('yt-playlist-1');
    expect(state.loadedPlaylistId).toBe('yt-playlist-1');
    expect(state.currentSong).toEqual(musicTrack);
  });
});

describe('classifyYouTubeFailure', () => {
  // The classifier returns a *code*, so these assertions are about behaviour rather than wording:
  // the same failure must pick the same remedy no matter how the copy is later rewritten.
  it('separates a disabled API from an exhausted quota, because the remedies differ', () => {
    expect(classifyYouTubeFailure(new Error('YouTube API failed: 403 (accessNotConfigured)')).code).toBe('api_disabled');
    expect(classifyYouTubeFailure(new Error('YouTube API failed: 403 (quotaExceeded)')).code).toBe('quota_exceeded');
    expect(classifyYouTubeFailure(new Error('YouTube API failed: 403 (dailyLimitExceeded)')).code).toBe('quota_exceeded');
  });

  it('recognises a Workspace restriction', () => {
    expect(classifyYouTubeFailure(new Error('YouTube API failed: 403 (forbidden)')).code).toBe('account_forbidden');
  });

  it('falls back to a generic access denial for an unclassified 403', () => {
    expect(classifyYouTubeFailure(new Error('YouTube API failed: 403')).code).toBe('access_denied');
  });

  it('treats 401 as an expired authorization', () => {
    const failure = classifyYouTubeFailure(new Error('YouTube API failed: 401'));
    expect(failure.code).toBe('auth_expired');
    expect(isYouTubeAuthFailure(new Error('YouTube API failed: 401'))).toBe(true);
  });

  it('distinguishes the proxy rate limit from the daily quota', () => {
    // Different recoveries: one clears in a minute, the other at midnight Pacific.
    expect(classifyYouTubeFailure(new Error('搜尋次數過多，請 30 秒後再試。')).code).toBe('search_limited');
    expect(classifyYouTubeFailure(new Error('YouTube API failed: 429')).code).toBe('search_limited');
  });

  it('classifies transient upstream failures as retryable', () => {
    expect(classifyYouTubeFailure(new Error('YouTube API failed: 502')).code).toBe('upstream_unavailable');
    expect(classifyYouTubeFailure(new Error('Failed to fetch')).code).toBe('upstream_unavailable');
    expect(classifyYouTubeFailure(new Error('Google Identity Services 載入逾時')).code).toBe('upstream_unavailable');
  });

  it('carries the status as detail without composing a sentence', () => {
    const failure = classifyYouTubeFailure(new Error('YouTube API failed: 502'));
    expect(failure.detail).toBe('502');
    // Never a translated sentence: detail is evidence, and copy lives in the i18n bundle.
    expect(failure.detail).not.toMatch(/[一-龥]/);
  });

  it('never returns an empty code for an unknown error', () => {
    expect(classifyYouTubeFailure(new Error('something odd')).code).toBe('unknown');
    expect(classifyYouTubeFailure(null).code).toBe('unknown');
    expect(classifyYouTubeFailure('').code).toBe('unknown');
  });

  it('does not mistake a timeout for an authorization failure', () => {
    // This is the bug the P1 item was about: a transient failure used to sign the user out.
    expect(isYouTubeAuthFailure(new Error('YouTube API failed: 502'))).toBe(false);
    expect(isYouTubeAuthFailure(new Error('搜尋次數過多'))).toBe(false);
  });
});

describe('loadYouTubePlaylist failure contract', () => {
  /**
   * The bug this pins down: `loadYouTubePlaylist` used to swallow its own errors, so `Library`
   * awaited it, saw success, and navigated to the player - where nothing was loaded and the
   * explanation had been left behind on the page the user just left. A caller cannot decide whether
   * to navigate if it cannot tell success from failure.
   */
  it('rejects instead of resolving when the provider fails', async () => {
    const failing = { getPlaylistTracks: vi.fn().mockRejectedValue(new Error('YouTube API failed: 403 (quotaExceeded)')) };
    usePlayerStore.setState({ ytProvider: failing as never, youtubeToken: 'token' });

    await expect(usePlayerStore.getState().loadYouTubePlaylist('playlist-1')).rejects.toThrow();

    // The reason is still recorded where the player's own UI reads it.
    expect(usePlayerStore.getState().youtubeError).toMatchObject({ code: 'quota_exceeded' });
  });

  it('rejects when there is no token rather than silently doing nothing', async () => {
    usePlayerStore.setState({ youtubeToken: null });
    await expect(usePlayerStore.getState().loadYouTubePlaylist('playlist-1')).rejects.toThrow();
    expect(usePlayerStore.getState().youtubeError).toMatchObject({ code: 'not_connected' });
  });

  it('resolves and clears the error when the load succeeds', async () => {
    const empty = { getPlaylistTracks: vi.fn().mockResolvedValue([]) };
    usePlayerStore.setState({ ytProvider: empty as never, youtubeToken: 'token', youtubeError: { code: 'quota_exceeded' } });

    await usePlayerStore.getState().loadYouTubePlaylist('playlist-1', { autoplay: false });

    expect(usePlayerStore.getState().youtubeError).toBeNull();
    expect(usePlayerStore.getState().loadedPlaylistId).toBe('playlist-1');
  });

  it('explains an empty Spotify queue instead of showing one without a reason', async () => {
    // Since February 2026 the Web API only serves a playlist's contents to its owner or a
    // collaborator; opening anyone else's playlist comes back as an empty array, not an error.
    const spotifyProvider = { getPlaylistTracks: vi.fn().mockResolvedValue([]) };
    usePlayerStore.setState({ activeSource: 'spotify', spotifyToken: 'token', spotifyProvider: spotifyProvider as never, spotifyError: null });

    await usePlayerStore.getState().loadSpotifyPlaylist('someone-elses-playlist');

    expect(usePlayerStore.getState().playlist).toEqual([]);
    expect(usePlayerStore.getState().spotifyError).toContain('只提供');
  });

  it('clears the previous reason when a readable Spotify playlist loads', async () => {
    const spotifyTrack: Song = { ...musicTrack, id: 'track-1', source: 'spotify', audioUrl: 'spotify:track:track-1' };
    // A non-empty playlist also starts playback, so the provider needs its playback call too.
    const spotifyProvider = {
      getPlaylistTracks: vi.fn().mockResolvedValue([spotifyTrack]),
      play: vi.fn().mockResolvedValue(true),
    };
    usePlayerStore.setState({
      activeSource: 'spotify',
      spotifyToken: 'token',
      spotifyProvider: spotifyProvider as never,
      spotifyError: '這個歌單讀不到曲目。',
    });

    await usePlayerStore.getState().loadSpotifyPlaylist('my-own-playlist');

    expect(usePlayerStore.getState().playlist).toEqual([spotifyTrack]);
    expect(usePlayerStore.getState().spotifyError).toBeNull();
  });

  describe('Spotify catalogue search', () => {
    const hit: Song = { ...musicTrack, id: 'sp-1', title: 'Night Signals', source: 'spotify', audioUrl: 'spotify:track:sp-1' };

    it('asks the provider for the term and keeps the results', async () => {
      const spotifyProvider = { searchTracks: vi.fn().mockResolvedValue([hit]) };
      usePlayerStore.setState({ spotifyToken: 'token', spotifyProvider: spotifyProvider as never, spotifySearchResults: [], spotifySearchQuery: '' });

      const results = await usePlayerStore.getState().searchSpotifySongs('  night signals  ');

      // Trimmed: a stray space would otherwise be part of the query Spotify ranks.
      expect(spotifyProvider.searchTracks).toHaveBeenCalledWith('night signals');
      expect(results).toEqual([hit]);
      expect(usePlayerStore.getState().spotifySearchResults).toEqual([hit]);
      expect(usePlayerStore.getState().spotifySearchQuery).toBe('night signals');
      expect(usePlayerStore.getState().spotifySearching).toBe(false);
    });

    it('never calls the API for an empty term', async () => {
      const spotifyProvider = { searchTracks: vi.fn() };
      usePlayerStore.setState({ spotifyToken: 'token', spotifyProvider: spotifyProvider as never, spotifySearchResults: [hit] });

      const results = await usePlayerStore.getState().searchSpotifySongs('   ');

      expect(spotifyProvider.searchTracks).not.toHaveBeenCalled();
      expect(results).toEqual([]);
      expect(usePlayerStore.getState().spotifySearchResults).toEqual([]);
    });

    it('explains a search made without a connection instead of returning nothing silently', async () => {
      const spotifyProvider = { searchTracks: vi.fn() };
      usePlayerStore.setState({ spotifyToken: null, spotifyProvider: spotifyProvider as never, spotifyError: null });

      await usePlayerStore.getState().searchSpotifySongs('night');

      expect(spotifyProvider.searchTracks).not.toHaveBeenCalled();
      expect(usePlayerStore.getState().spotifyError).toContain('連接 Spotify');
    });

    it('surfaces a failed search and stops the spinner', async () => {
      const spotifyProvider = { searchTracks: vi.fn().mockRejectedValue(new Error('Spotify API Error [429]')) };
      usePlayerStore.setState({ spotifyToken: 'token', spotifyProvider: spotifyProvider as never, spotifyError: null });

      await usePlayerStore.getState().searchSpotifySongs('night');

      expect(usePlayerStore.getState().spotifySearching).toBe(false);
      expect(usePlayerStore.getState().spotifyError).toContain('429');
    });
  });

  describe('pasting a Spotify playlist link', () => {
    const PLAYLIST_ID = '37i9dQZF1DXcBWIGoYBM5M';
    const spTrack: Song = { ...musicTrack, id: 'sp-1', title: 'Night Signals', source: 'spotify', audioUrl: 'spotify:track:sp-1' };

    it('opens a link whose contents are readable and starts playing', async () => {
      const spotifyProvider = {
        getPlaylist: vi.fn().mockResolvedValue({
          playlist: { id: PLAYLIST_ID, name: '我的歌單', source: 'spotify', trackCount: 1 },
          tracks: [spTrack],
        }),
        play: vi.fn().mockResolvedValue(true),
      };
      usePlayerStore.setState({ spotifyToken: 'token', spotifyProvider: spotifyProvider as never, playlist: [], spotifyError: null });

      const result = await usePlayerStore.getState().importSpotifyPlaylistLink(`https://open.spotify.com/playlist/${PLAYLIST_ID}?si=x`);

      expect(result).toEqual({ ok: true, name: '我的歌單', trackCount: 1 });
      expect(spotifyProvider.getPlaylist).toHaveBeenCalledWith(PLAYLIST_ID);
      expect(usePlayerStore.getState().playlist).toEqual([spTrack]);
    });

    it('distinguishes an unreadable playlist from a bad link', async () => {
      // Metadata came back, so the link was understood; the contents simply are not on offer.
      const spotifyProvider = {
        getPlaylist: vi.fn().mockResolvedValue({
          playlist: { id: PLAYLIST_ID, name: '別人的歌單', source: 'spotify', trackCount: 120 },
          tracks: [],
        }),
      };
      usePlayerStore.setState({ spotifyToken: 'token', spotifyProvider: spotifyProvider as never, spotifyError: null });

      const result = await usePlayerStore.getState().importSpotifyPlaylistLink(`spotify:playlist:${PLAYLIST_ID}`);

      expect(result).toEqual({ ok: false, reason: 'contents_unavailable', name: '別人的歌單' });
      // The name is kept in the message so the listener knows the link itself was fine.
      expect(usePlayerStore.getState().spotifyError).toContain('別人的歌單');
    });

    it('rejects a non-playlist link without touching the network', async () => {
      const spotifyProvider = { getPlaylist: vi.fn() };
      usePlayerStore.setState({ spotifyToken: 'token', spotifyProvider: spotifyProvider as never });

      const result = await usePlayerStore.getState().importSpotifyPlaylistLink('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT');

      expect(result).toEqual({ ok: false, reason: 'not_a_playlist_link' });
      expect(spotifyProvider.getPlaylist).not.toHaveBeenCalled();
    });

    it('reports a missing connection rather than a bad link', async () => {
      usePlayerStore.setState({ spotifyToken: null, spotifyError: null });

      const result = await usePlayerStore.getState().importSpotifyPlaylistLink(`spotify:playlist:${PLAYLIST_ID}`);

      expect(result).toEqual({ ok: false, reason: 'not_connected' });
    });
  });
});

describe('Spotify session restore (connected-first)', () => {
  const spotifySession = {
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    expiresAt: Date.now() + 3_600_000,
    clientId: 'testclientid0123456789abcdefgh',
  };

  beforeEach(() => {
    vi.mocked(finishSpotifyLogin).mockResolvedValue(spotifySession);
    usePlayerStore.setState({
      activeSource: 'local',
      spotifyToken: null,
      spotifyConnected: false,
      spotifyError: null,
      spotifyProvider: {
        setAccessToken: vi.fn(),
        getUserPlaylists: vi.fn().mockResolvedValue([]),
        getCurrentlyPlaying: vi.fn().mockResolvedValue({ song: null, isPlaying: false }),
      } as any,
      userPlaylists: [],
      selectedPlaylistId: null,
      loadedPlaylistId: null,
      playlist: [],
      currentSong: null,
    });
  });

  it('lands on the Spotify source after the session restores', async () => {
    await usePlayerStore.getState().restoreSpotifySession();

    const state = usePlayerStore.getState();
    expect(state.spotifyConnected).toBe(true);
    expect(state.spotifyToken).toBe(spotifySession.accessToken);
    expect(state.activeSource).toBe('spotify');
  });

  it('keeps the demo source when no session is stored', async () => {
    vi.mocked(finishSpotifyLogin).mockResolvedValue(null);
    await usePlayerStore.getState().restoreSpotifySession();

    expect(usePlayerStore.getState().spotifyConnected).toBe(false);
    expect(usePlayerStore.getState().activeSource).toBe('local');
  });
});

describe('resolveInitialActiveSource (connected-first default)', () => {
  const read = (stored: unknown) => {
    const localStorage = {
      getItem: vi.fn((key: string) => {
        if (key === 'echora.spotify.session' && stored) return JSON.stringify(stored);
        return null;
      }),
      setItem: vi.fn(),
    };
    vi.stubGlobal('window', { localStorage, dispatchEvent: vi.fn() });
    // The credential store reads its Client ID once at module load (before any window stub), so the
    // test states it explicitly the way the app itself would have it in a browser.
    useSpotifyCredentialStore.getState().setClientId('testclientid0123456789abcdefgh');
    return resolveInitialActiveSource();
  };

  it('defaults to Spotify when a stored session exists', () => {
    expect(
      read({
        accessToken: 'a',
        refreshToken: 'r',
        expiresAt: Date.now() + 3_600_000,
        clientId: 'testclientid0123456789abcdefgh',
      }),
    ).toBe('spotify');
  });

  it('falls back to the local demo source without a stored session', () => {
    expect(read(null)).toBe('local');
  });

  it('falls back to the local demo source when the session belongs to another app', () => {
    expect(
      read({
        accessToken: 'a',
        refreshToken: 'r',
        expiresAt: Date.now() + 3_600_000,
        clientId: 'anotherappclientid0123456789abcdefgh',
      }),
    ).toBe('local');
  });
});
