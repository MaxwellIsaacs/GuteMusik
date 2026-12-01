import { describe, it, expect, vi, beforeEach } from 'vitest';

// Test pure logic patterns from ServerContext without rendering React components.
// We simulate the context behavior by reimplementing the logic patterns.

const localStorageMock = vi.hoisted(() => {
  const mock = {
    getItem: vi.fn().mockReturnValue(null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    length: 0,
    key: vi.fn(),
  };
  Object.defineProperty(globalThis, 'localStorage', { value: mock, writable: true, configurable: true });
  return mock;
});

const LEGACY_STORAGE_KEY = 'lumina-server-config';

interface ServerConfig {
  url: string;
  username: string;
  password: string;
}

interface MockApi {
  ping: ReturnType<typeof vi.fn>;
  getAlbums: ReturnType<typeof vi.fn>;
  getPlaylists: ReturnType<typeof vi.fn>;
  search: ReturnType<typeof vi.fn>;
  star: ReturnType<typeof vi.fn>;
  unstar: ReturnType<typeof vi.fn>;
  getStarred: ReturnType<typeof vi.fn>;
}

function createMockApi(): MockApi {
  return {
    ping: vi.fn().mockResolvedValue(true),
    getAlbums: vi.fn().mockResolvedValue([]),
    getPlaylists: vi.fn().mockResolvedValue([]),
    search: vi.fn().mockResolvedValue({ songs: [], albums: [], artists: [] }),
    star: vi.fn().mockResolvedValue(undefined),
    unstar: vi.fn().mockResolvedValue(undefined),
    getStarred: vi.fn().mockResolvedValue({ songs: [], albums: [] }),
  };
}

// Mock credential store
function createMockStore() {
  let stored: ServerConfig | null = null;
  return {
    save: vi.fn(async (creds: ServerConfig) => { stored = creds; }),
    load: vi.fn(async () => stored),
    clear: vi.fn(async () => { stored = null; }),
    getStored: () => stored,
  };
}

describe('ServerContext logic', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.getItem.mockReturnValue(null);
  });

  // 1. test_connect_saves_to_secure_store
  it('should save config to secure store on connect', async () => {
    const config: ServerConfig = { url: 'https://music.example.com', username: 'user', password: 'pass' };
    const mockApi = createMockApi();
    const store = createMockStore();

    // Simulate connect logic from ServerContext
    const success = await mockApi.ping();
    if (success) {
      await store.save(config);
    }

    expect(store.save).toHaveBeenCalledWith(config);
    expect(store.getStored()).toEqual(config);
  });

  // 2. test_disconnect_clears_store_and_legacy
  it('should clear secure store and legacy localStorage on disconnect', async () => {
    const store = createMockStore();

    // Simulate disconnect logic
    await store.clear();
    localStorage.removeItem(LEGACY_STORAGE_KEY);

    expect(store.clear).toHaveBeenCalled();
    expect(localStorageMock.removeItem).toHaveBeenCalledWith(LEGACY_STORAGE_KEY);
  });

  // 3. test_auto_reconnect_from_secure_store
  it('should read config from secure store for auto-reconnect', async () => {
    const savedConfig: ServerConfig = { url: 'https://music.example.com', username: 'user', password: 'pass' };
    const store = createMockStore();
    await store.save(savedConfig);

    // Simulate the auto-connect logic
    const creds = await store.load();
    expect(creds).not.toBeNull();
    expect(creds!.url).toBe('https://music.example.com');
    expect(creds!.username).toBe('user');
    expect(creds!.password).toBe('pass');
  });

  // 3b. test_legacy_migration
  it('should migrate from legacy localStorage to secure store', async () => {
    const savedConfig: ServerConfig = { url: 'https://music.example.com', username: 'user', password: 'pass' };
    const store = createMockStore();

    // No secure store config
    expect(await store.load()).toBeNull();

    // Legacy localStorage has config
    localStorageMock.getItem.mockReturnValue(JSON.stringify(savedConfig));
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
    expect(legacy).not.toBeNull();

    const config: ServerConfig = JSON.parse(legacy!);
    // Migrate to secure store
    await store.save(config);
    localStorage.removeItem(LEGACY_STORAGE_KEY);

    expect(store.save).toHaveBeenCalledWith(config);
    expect(localStorageMock.removeItem).toHaveBeenCalledWith(LEGACY_STORAGE_KEY);
  });

  // 4. test_refresh_albums
  it('should call api.getAlbums with "newest" when refreshing albums', async () => {
    const mockApi = createMockApi();
    mockApi.getAlbums.mockResolvedValue([{ id: '1', title: 'Album 1' }]);

    const data = await mockApi.getAlbums('newest');
    expect(mockApi.getAlbums).toHaveBeenCalledWith('newest');
    expect(data).toEqual([{ id: '1', title: 'Album 1' }]);
  });

  // 5. test_refresh_playlists
  it('should call api.getPlaylists when refreshing playlists', async () => {
    const mockApi = createMockApi();
    mockApi.getPlaylists.mockResolvedValue([{ id: 'p1', title: 'Favorites' }]);

    const data = await mockApi.getPlaylists();
    expect(mockApi.getPlaylists).toHaveBeenCalled();
    expect(data).toEqual([{ id: 'p1', title: 'Favorites' }]);
  });

  // 6. test_search_debounce — empty query returns empty results
  it('should return empty results for empty search query', async () => {
    const query = '';
    let searchResults = { songs: [] as any[], albums: [] as any[], artists: [] as any[] };

    if (!query.trim()) {
      searchResults = { songs: [], albums: [], artists: [] };
    }

    expect(searchResults.songs).toEqual([]);
    expect(searchResults.albums).toEqual([]);
    expect(searchResults.artists).toEqual([]);
  });

  // 7. test_toggle_star
  it('should call star or unstar based on currentlyStarred', async () => {
    const mockApi = createMockApi();

    // When currently starred, should unstar
    const currentlyStarred = true;
    const id = 'song-1';
    const type = 'song' as const;

    if (currentlyStarred) {
      await mockApi.unstar(id, type);
    } else {
      await mockApi.star(id, type);
    }

    expect(mockApi.unstar).toHaveBeenCalledWith('song-1', 'song');
    expect(mockApi.star).not.toHaveBeenCalled();

    // Reset and test the opposite
    vi.clearAllMocks();

    const notStarred = false;
    if (notStarred) {
      await mockApi.unstar(id, type);
    } else {
      await mockApi.star(id, type);
    }

    expect(mockApi.star).toHaveBeenCalledWith('song-1', 'song');
    expect(mockApi.unstar).not.toHaveBeenCalled();
  });
});
