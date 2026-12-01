#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";

const config = {
  url: process.env.NAVIDROME_URL || "http://localhost:4533",
  username: process.env.NAVIDROME_USERNAME,
  password: process.env.NAVIDROME_PASSWORD,
};

if (!config.username || !config.password) {
  console.error("NAVIDROME_USERNAME and NAVIDROME_PASSWORD are required");
  process.exit(1);
}

// Subsonic API helper
async function subsonicRequest(endpoint, params = {}) {
  const url = new URL(`${config.url}/rest/${endpoint}`);
  url.searchParams.set("u", config.username);
  url.searchParams.set("p", config.password);
  url.searchParams.set("v", "1.16.1");
  url.searchParams.set("c", "LuminaMCP");
  url.searchParams.set("f", "json");

  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      value.forEach((v) => url.searchParams.append(key, v));
    } else if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }

  let response;
  try {
    response = await fetch(url.toString());
  } catch (err) {
    if (err.code === "ECONNREFUSED" || err.cause?.code === "ECONNREFUSED") {
      throw new Error(
        `Cannot reach Navidrome at ${config.url}. Is the server running?`
      );
    }
    throw new Error(`Network error: ${err.message}`);
  }

  const data = await response.json();

  if (data["subsonic-response"].status === "failed") {
    const err = data["subsonic-response"].error;
    const code = err?.code;
    const message = err?.message || "Unknown API error";

    if (code === 40) throw new Error("Authentication failed. Check NAVIDROME_USERNAME and NAVIDROME_PASSWORD.");
    if (code === 70) throw new Error(`Not found: ${message}`);
    if (code === 50) throw new Error(`Permission denied: ${message}`);
    throw new Error(`Subsonic API error (${code}): ${message}`);
  }

  return data["subsonic-response"];
}

function formatDuration(seconds) {
  if (!seconds) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function formatTrack(song) {
  return {
    id: song.id,
    title: song.title || "Unknown",
    artist: song.artist || "Unknown",
    album: song.album || "Unknown",
    duration: formatDuration(song.duration),
    year: song.year,
  };
}

function formatAlbum(album) {
  return {
    id: album.id,
    title: album.name || album.title || "Unknown",
    artist: album.artist || "Unknown",
    year: album.year,
    trackCount: album.songCount || 0,
  };
}

// Create MCP server
const server = new McpServer({
  name: "lumina-mcp",
  version: "1.1.0",
});

// Search tool
server.tool(
  "search",
  "Search for songs, albums, and artists in the music library",
  {
    query: { type: "string", description: "Search query" },
    type: {
      type: "string",
      description: "Type to search: 'all', 'songs', 'albums', 'artists'",
      default: "all",
    },
  },
  async ({ query, type = "all" }) => {
    const data = await subsonicRequest("search3", {
      query,
      songCount: type === "all" || type === "songs" ? 20 : 0,
      albumCount: type === "all" || type === "albums" ? 10 : 0,
      artistCount: type === "all" || type === "artists" ? 10 : 0,
    });

    const result = data.searchResult3 || {};
    const output = [];

    if (result.song?.length) {
      output.push("## Songs");
      result.song.forEach((s) => {
        const t = formatTrack(s);
        output.push(`- **${t.title}** by ${t.artist} (${t.album}) [${t.duration}] — id: ${t.id}`);
      });
    }

    if (result.album?.length) {
      output.push("\n## Albums");
      result.album.forEach((a) => {
        const album = formatAlbum(a);
        output.push(`- **${album.title}** by ${album.artist} (${album.year || "?"}) — id: ${album.id}`);
      });
    }

    if (result.artist?.length) {
      output.push("\n## Artists");
      result.artist.forEach((a) => {
        output.push(`- **${a.name}** (${a.albumCount || 0} albums) — id: ${a.id}`);
      });
    }

    return { content: [{ type: "text", text: output.join("\n") || "No results found." }] };
  }
);

// Get album tracks
server.tool(
  "get_album",
  "Get all tracks from an album by album ID",
  {
    albumId: { type: "string", description: "Album ID" },
  },
  async ({ albumId }) => {
    const data = await subsonicRequest("getAlbum", { id: albumId });
    const album = data.album;
    const tracks = (album.song || []).map(formatTrack);

    const output = [`# ${album.name} by ${album.artist}`, `Year: ${album.year || "Unknown"}`, ""];
    tracks.forEach((t, i) => {
      output.push(`${i + 1}. ${t.title} [${t.duration}] — id: ${t.id}`);
    });

    return { content: [{ type: "text", text: output.join("\n") }] };
  }
);

// List playlists
server.tool("list_playlists", "List all playlists", {}, async () => {
  const data = await subsonicRequest("getPlaylists");
  const playlists = data.playlists?.playlist || [];

  if (!playlists.length) {
    return { content: [{ type: "text", text: "No playlists found." }] };
  }

  const output = ["# Playlists", ""];
  playlists.forEach((p) => {
    output.push(`- **${p.name}** (${p.songCount} tracks) — id: ${p.id}`);
  });

  return { content: [{ type: "text", text: output.join("\n") }] };
});

// Get playlist tracks
server.tool(
  "get_playlist",
  "Get all tracks in a playlist",
  {
    playlistId: { type: "string", description: "Playlist ID" },
  },
  async ({ playlistId }) => {
    const data = await subsonicRequest("getPlaylist", { id: playlistId });
    const playlist = data.playlist;
    const tracks = (playlist.entry || []).map(formatTrack);

    const output = [`# ${playlist.name}`, playlist.comment || "", ""];
    tracks.forEach((t, i) => {
      output.push(`${i + 1}. ${t.title} by ${t.artist} [${t.duration}] — id: ${t.id}`);
    });

    return { content: [{ type: "text", text: output.join("\n") }] };
  }
);

// Create playlist
server.tool(
  "create_playlist",
  "Create a new playlist, optionally with initial tracks",
  {
    name: { type: "string", description: "Playlist name" },
    songIds: {
      type: "array",
      items: { type: "string" },
      description: "Optional array of song IDs to add",
    },
  },
  async ({ name, songIds = [] }) => {
    const params = { name };
    if (songIds.length) {
      params.songId = songIds;
    }

    await subsonicRequest("createPlaylist", params);
    return { content: [{ type: "text", text: `Created playlist "${name}" with ${songIds.length} tracks.` }] };
  }
);

// Update playlist (consolidated: rename, describe, add, remove)
server.tool(
  "update_playlist",
  "Update a playlist: rename, change description, add tracks, remove tracks. Include only what you want to change.",
  {
    playlistId: { type: "string", description: "Playlist ID" },
    name: { type: "string", description: "New name (optional)" },
    comment: { type: "string", description: "New description (optional)" },
    addSongIds: {
      type: "array",
      items: { type: "string" },
      description: "Song IDs to append (optional)",
    },
    removeIndices: {
      type: "array",
      items: { type: "number" },
      description: "Track indices (0-based) to remove (optional)",
    },
  },
  async ({ playlistId, name, comment, addSongIds, removeIndices }) => {
    // Build params. Subsonic processes removes before adds in a single call.
    const params = { playlistId };
    if (name) params.name = name;
    if (comment) params.comment = comment;
    if (removeIndices?.length) params.songIndexToRemove = removeIndices;
    if (addSongIds?.length) params.songIdToAdd = addSongIds;

    await subsonicRequest("updatePlaylist", params);

    const actions = [];
    if (name) actions.push(`renamed to "${name}"`);
    if (comment) actions.push("description updated");
    if (removeIndices?.length) actions.push(`removed ${removeIndices.length} tracks`);
    if (addSongIds?.length) actions.push(`added ${addSongIds.length} tracks`);

    return {
      content: [{ type: "text", text: `Playlist updated: ${actions.join(", ")}.` }],
    };
  }
);

// Star/favorite item
server.tool(
  "star",
  "Add a song, album, or artist to favorites",
  {
    id: { type: "string", description: "Item ID" },
    type: {
      type: "string",
      description: "Type: 'song', 'album', or 'artist'",
      default: "song",
    },
  },
  async ({ id, type = "song" }) => {
    const params = {};
    if (type === "album") params.albumId = id;
    else if (type === "artist") params.artistId = id;
    else params.id = id;

    await subsonicRequest("star", params);
    return { content: [{ type: "text", text: `Starred ${type}.` }] };
  }
);

// Unstar item
server.tool(
  "unstar",
  "Remove a song, album, or artist from favorites",
  {
    id: { type: "string", description: "Item ID" },
    type: {
      type: "string",
      description: "Type: 'song', 'album', or 'artist'",
      default: "song",
    },
  },
  async ({ id, type = "song" }) => {
    const params = {};
    if (type === "album") params.albumId = id;
    else if (type === "artist") params.artistId = id;
    else params.id = id;

    await subsonicRequest("unstar", params);
    return { content: [{ type: "text", text: `Unstarred ${type}.` }] };
  }
);

// Get starred/favorites
server.tool("get_favorites", "Get all starred songs and albums", {}, async () => {
  const data = await subsonicRequest("getStarred2");
  const starred = data.starred2 || {};

  const output = [];

  if (starred.song?.length) {
    output.push("## Favorite Songs");
    starred.song.forEach((s) => {
      const t = formatTrack(s);
      output.push(`- **${t.title}** by ${t.artist} — id: ${t.id}`);
    });
  }

  if (starred.album?.length) {
    output.push("\n## Favorite Albums");
    starred.album.forEach((a) => {
      const album = formatAlbum(a);
      output.push(`- **${album.title}** by ${album.artist} — id: ${album.id}`);
    });
  }

  return { content: [{ type: "text", text: output.join("\n") || "No favorites yet." }] };
});

// Get random songs
server.tool(
  "get_random_songs",
  "Get random songs from the library",
  {
    count: { type: "number", description: "Number of songs (default 20)", default: 20 },
    genre: { type: "string", description: "Optional genre filter" },
    fromYear: { type: "number", description: "Optional start year" },
    toYear: { type: "number", description: "Optional end year" },
  },
  async ({ count = 20, genre, fromYear, toYear }) => {
    const params = { size: count };
    if (genre) params.genre = genre;
    if (fromYear) params.fromYear = fromYear;
    if (toYear) params.toYear = toYear;

    const data = await subsonicRequest("getRandomSongs", params);
    const songs = (data.randomSongs?.song || []).map(formatTrack);

    const output = ["# Random Songs", ""];
    songs.forEach((t) => {
      output.push(`- **${t.title}** by ${t.artist} (${t.album}) [${t.duration}] — id: ${t.id}`);
    });

    return { content: [{ type: "text", text: output.join("\n") }] };
  }
);

// Get artist albums
server.tool(
  "get_artist",
  "Get all albums by an artist",
  {
    artistId: { type: "string", description: "Artist ID" },
  },
  async ({ artistId }) => {
    const data = await subsonicRequest("getArtist", { id: artistId });
    const artist = data.artist;
    const albums = (artist.album || []).map(formatAlbum);

    const output = [`# ${artist.name}`, `${albums.length} albums`, ""];
    albums.forEach((a) => {
      output.push(`- **${a.title}** (${a.year || "?"}, ${a.trackCount} tracks) — id: ${a.id}`);
    });

    return { content: [{ type: "text", text: output.join("\n") }] };
  }
);

// Get recently played
server.tool(
  "get_recently_played",
  "Get recently played songs",
  {
    count: { type: "number", description: "Number of songs (default 20)", default: 20 },
  },
  async ({ count = 20 }) => {
    // Navidrome uses getAlbumList2 with type=recent for recently played albums
    const data = await subsonicRequest("getAlbumList2", { type: "recent", size: count });
    const albums = (data.albumList2?.album || []).map(formatAlbum);

    const output = ["# Recently Played Albums", ""];
    albums.forEach((a) => {
      output.push(`- **${a.title}** by ${a.artist} — id: ${a.id}`);
    });

    return { content: [{ type: "text", text: output.join("\n") }] };
  }
);

// ============ LIBRARY BROWSING TOOLS ============

// Browse library by category
server.tool(
  "browse",
  "Browse the music library by category: albums, artists, or genres",
  {
    category: {
      type: "string",
      description: "Category to browse: 'albums', 'artists', 'genres'",
    },
    type: {
      type: "string",
      description:
        "For albums only: 'newest', 'random', 'alphabetical', 'frequent', 'recent', 'starred'. Default 'newest'",
    },
    size: { type: "number", description: "Number of results (default 50)" },
    offset: { type: "number", description: "Pagination offset (default 0)" },
  },
  async ({ category, type = "newest", size = 50, offset = 0 }) => {
    if (category === "albums") {
      const data = await subsonicRequest("getAlbumList2", { type, size, offset });
      const albums = (data.albumList2?.album || []).map(formatAlbum);

      if (!albums.length) {
        return { content: [{ type: "text", text: "No albums found." }] };
      }

      const output = [`# Albums (${type})`, ""];
      albums.forEach((a) => {
        output.push(`- **${a.title}** by ${a.artist} (${a.year || "?"}, ${a.trackCount} tracks) — id: ${a.id}`);
      });

      return { content: [{ type: "text", text: output.join("\n") }] };
    }

    if (category === "artists") {
      const data = await subsonicRequest("getArtists");
      const indices = data.artists?.index || [];

      if (!indices.length) {
        return { content: [{ type: "text", text: "No artists found." }] };
      }

      const output = ["# Artists", ""];
      indices.forEach((idx) => {
        output.push(`## ${idx.name}`);
        (idx.artist || []).forEach((a) => {
          output.push(`- **${a.name}** (${a.albumCount || 0} albums) — id: ${a.id}`);
        });
      });

      return { content: [{ type: "text", text: output.join("\n") }] };
    }

    if (category === "genres") {
      const data = await subsonicRequest("getGenres");
      const genres = data.genres?.genre || [];

      if (!genres.length) {
        return { content: [{ type: "text", text: "No genres found." }] };
      }

      const output = ["# Genres", ""];
      genres.forEach((g) => {
        output.push(`- **${g.value}** (${g.songCount} songs, ${g.albumCount} albums)`);
      });

      return { content: [{ type: "text", text: output.join("\n") }] };
    }

    return { content: [{ type: "text", text: `Unknown category "${category}". Use 'albums', 'artists', or 'genres'.` }] };
  }
);

// Get single song details
server.tool(
  "get_song",
  "Get full details for a single song by ID",
  {
    songId: { type: "string", description: "Song ID" },
  },
  async ({ songId }) => {
    const data = await subsonicRequest("getSong", { id: songId });
    const song = data.song;
    const t = formatTrack(song);

    const output = [
      `# ${t.title}`,
      `**Artist:** ${t.artist}`,
      `**Album:** ${t.album}`,
      `**Duration:** ${t.duration}`,
      t.year ? `**Year:** ${t.year}` : null,
      song.genre ? `**Genre:** ${song.genre}` : null,
      song.bitRate ? `**Bitrate:** ${song.bitRate} kbps` : null,
      song.suffix ? `**Format:** ${song.suffix}` : null,
      `**ID:** ${t.id}`,
    ].filter(Boolean);

    return { content: [{ type: "text", text: output.join("\n") }] };
  }
);

// Get similar songs
server.tool(
  "get_similar_songs",
  "Get songs similar to a given song",
  {
    songId: { type: "string", description: "Song ID to find similar songs for" },
    count: { type: "number", description: "Number of results (default 20)" },
  },
  async ({ songId, count = 20 }) => {
    const data = await subsonicRequest("getSimilarSongs2", {
      id: songId,
      count: String(count),
    });

    const songs = (data.similarSongs2?.song || []).map(formatTrack);

    if (!songs.length) {
      return { content: [{ type: "text", text: "No similar songs found." }] };
    }

    const output = ["# Similar Songs", ""];
    songs.forEach((t) => {
      output.push(
        `- **${t.title}** by ${t.artist} (${t.album}) [${t.duration}] — id: ${t.id}`
      );
    });

    return { content: [{ type: "text", text: output.join("\n") }] };
  }
);

// Get lyrics
server.tool(
  "get_lyrics",
  "Get lyrics for a song by artist and title",
  {
    artist: { type: "string", description: "Artist name" },
    title: { type: "string", description: "Song title" },
  },
  async ({ artist, title }) => {
    const data = await subsonicRequest("getLyrics", { artist, title });
    const lyrics = data.lyrics?.value;

    if (!lyrics) {
      return {
        content: [{ type: "text", text: `No lyrics found for "${title}" by ${artist}.` }],
      };
    }

    return {
      content: [{ type: "text", text: `# ${title} — ${artist}\n\n${lyrics}` }],
    };
  }
);

// ============ QUEUE TOOLS ============

const QUEUE_PLAYLIST_NAME = "Claude Queue";

// Helper to find or create the Claude Queue playlist
async function getOrCreateQueuePlaylist() {
  const data = await subsonicRequest("getPlaylists");
  const playlists = data.playlists?.playlist || [];
  const existing = playlists.find((p) => p.name === QUEUE_PLAYLIST_NAME);

  if (existing) {
    return existing.id;
  }

  // Create the playlist
  await subsonicRequest("createPlaylist", { name: QUEUE_PLAYLIST_NAME });

  // Fetch again to get the ID
  const data2 = await subsonicRequest("getPlaylists");
  const created = (data2.playlists?.playlist || []).find((p) => p.name === QUEUE_PLAYLIST_NAME);
  return created?.id;
}

// Helper to clear a playlist
async function clearPlaylist(playlistId) {
  const data = await subsonicRequest("getPlaylist", { id: playlistId });
  const trackCount = data.playlist?.entry?.length || 0;

  if (trackCount > 0) {
    // Remove all tracks by index (0 to n-1)
    const indices = Array.from({ length: trackCount }, (_, i) => i);
    await subsonicRequest("updatePlaylist", {
      playlistId,
      songIndexToRemove: indices,
    });
  }
}

// Get queue
server.tool(
  "get_queue",
  "Get the current play queue",
  {},
  async () => {
    const data = await subsonicRequest("getPlayQueue");
    const queue = data.playQueue;

    if (!queue?.entry?.length) {
      return { content: [{ type: "text", text: "Queue is empty." }] };
    }

    const tracks = queue.entry.map(formatTrack);
    const currentId = queue.current;

    const output = ["# Current Queue", ""];
    tracks.forEach((t, i) => {
      const marker = t.id === currentId ? "▶ " : "  ";
      output.push(`${marker}${i + 1}. **${t.title}** by ${t.artist} [${t.duration}] — id: ${t.id}`);
    });

    return { content: [{ type: "text", text: output.join("\n") }] };
  }
);

// Queue songs (append to existing queue)
server.tool(
  "queue_songs",
  "Add songs to the play queue. Also syncs to 'Claude Queue' playlist in Lumina.",
  {
    songIds: {
      type: "array",
      items: { type: "string" },
      description: "Array of song IDs to add to the queue",
    },
  },
  async ({ songIds }) => {
    try {
      if (!songIds?.length) {
        return { content: [{ type: "text", text: "No songs provided." }] };
      }

      // Get existing queue
      const data = await subsonicRequest("getPlayQueue");
      const existingIds = (data.playQueue?.entry || []).map((e) => e.id);
      const currentId = data.playQueue?.current || songIds[0];

      // Merge: existing + new
      const allIds = [...existingIds, ...songIds];

      // Save to Navidrome play queue
      await subsonicRequest("savePlayQueue", {
        id: allIds,
        current: currentId,
      });

      // Also sync to Claude Queue playlist for visibility in Lumina
      const playlistId = await getOrCreateQueuePlaylist();
      if (playlistId) {
        await subsonicRequest("updatePlaylist", {
          playlistId,
          songIdToAdd: songIds,
        });
      }

      return {
        content: [{
          type: "text",
          text: `Added ${songIds.length} songs to queue (${allIds.length} total). Check "Claude Queue" playlist in Lumina to play.`
        }]
      };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }] };
    }
  }
);

// Set queue (replace entire queue)
server.tool(
  "set_queue",
  "Replace the entire play queue with new songs. Also syncs to 'Claude Queue' playlist.",
  {
    songIds: {
      type: "array",
      items: { type: "string" },
      description: "Array of song IDs for the new queue",
    },
  },
  async ({ songIds }) => {
    try {
      if (!songIds?.length) {
        return { content: [{ type: "text", text: "No songs provided." }] };
      }

      // Save to Navidrome play queue
      await subsonicRequest("savePlayQueue", {
        id: songIds,
        current: songIds[0],
      });

      // Sync to Claude Queue playlist
      const playlistId = await getOrCreateQueuePlaylist();
      if (playlistId) {
        await clearPlaylist(playlistId);
        await subsonicRequest("updatePlaylist", {
          playlistId,
          songIdToAdd: songIds,
        });
      }

      return {
        content: [{
          type: "text",
          text: `Queue set to ${songIds.length} songs. Check "Claude Queue" playlist in Lumina to play.`
        }]
      };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }] };
    }
  }
);

// Clear queue
server.tool(
  "clear_queue",
  "Clear the play queue",
  {},
  async () => {
    try {
      // Clear Navidrome play queue by saving empty
      await subsonicRequest("savePlayQueue", { id: [] });

      // Also clear the Claude Queue playlist
      const playlistId = await getOrCreateQueuePlaylist();
      if (playlistId) {
        await clearPlaylist(playlistId);
      }

      return { content: [{ type: "text", text: "Queue cleared." }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }] };
    }
  }
);

// Queue an entire album
server.tool(
  "queue_album",
  "Add all tracks from an album to the queue",
  {
    albumId: { type: "string", description: "Album ID" },
    prepend: { type: "boolean", description: "If true, add to front of queue", default: false },
  },
  async ({ albumId, prepend = false }) => {
    try {
      // Get album tracks
      const albumData = await subsonicRequest("getAlbum", { id: albumId });
      const album = albumData.album;
      const trackIds = (album.song || []).map((s) => s.id);

      if (!trackIds.length) {
        return { content: [{ type: "text", text: "Album has no tracks." }] };
      }

      // Get existing queue
      const queueData = await subsonicRequest("getPlayQueue");
      const existingIds = (queueData.playQueue?.entry || []).map((e) => e.id);

      // Merge
      const allIds = prepend ? [...trackIds, ...existingIds] : [...existingIds, ...trackIds];
      const currentId = prepend ? trackIds[0] : (queueData.playQueue?.current || trackIds[0]);

      // Save queue
      await subsonicRequest("savePlayQueue", {
        id: allIds,
        current: currentId,
      });

      // Sync to Claude Queue playlist
      const playlistId = await getOrCreateQueuePlaylist();
      if (playlistId) {
        if (prepend) {
          // For prepend, we need to recreate the playlist
          await clearPlaylist(playlistId);
          await subsonicRequest("updatePlaylist", {
            playlistId,
            songIdToAdd: allIds,
          });
        } else {
          await subsonicRequest("updatePlaylist", {
            playlistId,
            songIdToAdd: trackIds,
          });
        }
      }

      return {
        content: [{
          type: "text",
          text: `Added "${album.name}" (${trackIds.length} tracks) to queue. Check "Claude Queue" playlist in Lumina.`
        }]
      };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }] };
    }
  }
);

// ============ SMART PLAYLIST, DOWNLOAD, SCAN TOOLS ============

// Smart playlist generator
server.tool(
  "smart_playlist",
  "Generate a playlist from filters: genre, year range, artist. Searches the library, deduplicates, and creates a new playlist.",
  {
    name: { type: "string", description: "Name for the new playlist" },
    genre: { type: "string", description: "Genre filter (optional)" },
    fromYear: { type: "number", description: "Start year, inclusive (optional)" },
    toYear: { type: "number", description: "End year, inclusive (optional)" },
    artist: { type: "string", description: "Artist name filter, partial match (optional)" },
    count: { type: "number", description: "Max number of tracks (default 30)" },
  },
  async ({ name, genre, fromYear, toYear, artist, count = 30 }) => {
    try {
      const songMap = new Map();

      // Source 1: getRandomSongs with genre/year filters
      const randomParams = { size: count * 2 };
      if (genre) randomParams.genre = genre;
      if (fromYear) randomParams.fromYear = fromYear;
      if (toYear) randomParams.toYear = toYear;

      const randomData = await subsonicRequest("getRandomSongs", randomParams);
      for (const song of randomData.randomSongs?.song || []) {
        songMap.set(song.id, song);
      }

      // Source 2: search by artist if provided
      if (artist) {
        const searchData = await subsonicRequest("search3", {
          query: artist,
          songCount: count,
          albumCount: 0,
          artistCount: 0,
        });
        for (const song of searchData.searchResult3?.song || []) {
          songMap.set(song.id, song);
        }
      }

      // Deduplicated results
      const allSongs = [...songMap.values()];

      if (!allSongs.length) {
        return {
          content: [{ type: "text", text: "No songs found matching those filters." }],
        };
      }

      // Trim to count
      const selected = allSongs.slice(0, count);
      const songIds = selected.map((s) => s.id);

      // Create playlist
      const params = { name };
      params.songId = songIds;
      await subsonicRequest("createPlaylist", params);

      // Format output
      const tracks = selected.map(formatTrack);
      const output = [`# Playlist: ${name}`, `${tracks.length} tracks`, ""];
      tracks.forEach((t, i) => {
        output.push(`${i + 1}. **${t.title}** by ${t.artist} (${t.album}) [${t.duration}]`);
      });

      return { content: [{ type: "text", text: output.join("\n") }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err.message}` }] };
    }
  }
);

// Download album via external Python downloader
server.tool(
  "download",
  "Download an album from YouTube via yt-dlp. Searches YouTube, downloads as MP3, tags with ID3 metadata from MusicBrainz. Long-running operation.",
  {
    artist: { type: "string", description: "Artist name" },
    album: { type: "string", description: "Album name" },
    year: { type: "string", description: "Release year for ID3 tags (optional)" },
    genre: { type: "string", description: "Genre for ID3 tags (default 'Rock')" },
    tracks: {
      type: "array",
      items: { type: "string" },
      description: "Explicit track list. If omitted, fetches from MusicBrainz (optional)",
    },
  },
  async ({ artist, album, year = "", genre = "Rock", tracks }) => {
    if (!process.env.MUSIC_DOWNLOADER_PATH) {
      return {
        content: [{ type: "text", text: "Download tool not configured. Set MUSIC_DOWNLOADER_PATH env var." }],
      };
    }

    if (!fs.existsSync(process.env.MUSIC_DOWNLOADER_PATH)) {
      return {
        content: [{ type: "text", text: `Downloader script not found at: ${process.env.MUSIC_DOWNLOADER_PATH}` }],
      };
    }

    const args = [
      process.env.MUSIC_DOWNLOADER_PATH,
      artist,
      album,
      year,
      genre,
    ];
    if (tracks?.length) {
      args.push("-t", ...tracks);
    }

    const execFileAsync = promisify(execFile);
    const env = { ...process.env };
    if (process.env.MUSIC_ROOT) {
      env.MUSIC_ROOT = process.env.MUSIC_ROOT;
    }

    try {
      const { stdout, stderr } = await execFileAsync("python3", args, {
        timeout: 600000, // 10 minutes
        env,
      });
      const output = [stdout, stderr].filter(Boolean).join("\n");
      return {
        content: [{ type: "text", text: `Download complete.\n\n${output}` }],
      };
    } catch (err) {
      const output = [err.stdout, err.stderr, err.message].filter(Boolean).join("\n");
      return {
        content: [{ type: "text", text: `Download failed.\n\n${output}` }],
      };
    }
  }
);

// Trigger Navidrome library scan
server.tool(
  "scan_library",
  "Trigger a Navidrome media scan. Useful after downloading new music to make it appear in the library.",
  {},
  async () => {
    await subsonicRequest("startScan");
    return {
      content: [{ type: "text", text: "Library scan triggered. New music will appear shortly." }],
    };
  }
);

// ============ MCP RESOURCES ============

// Playlist index resource
server.resource(
  "playlists",
  "lumina://playlists",
  async (uri) => {
    const data = await subsonicRequest("getPlaylists");
    const playlists = data.playlists?.playlist || [];

    const output = ["# Playlists", ""];
    if (!playlists.length) {
      output.push("No playlists found.");
    } else {
      playlists.forEach((p) => {
        output.push(`- **${p.name}** (${p.songCount || 0} tracks) — id: ${p.id}`);
      });
    }

    return {
      contents: [{
        uri: uri.href,
        mimeType: "text/plain",
        text: output.join("\n"),
      }],
    };
  }
);

// Library stats resource
server.resource(
  "library-stats",
  "lumina://library/stats",
  async (uri) => {
    // Fetch counts from multiple endpoints
    const [albumData, artistData, genreData] = await Promise.all([
      subsonicRequest("getAlbumList2", { type: "newest", size: 1 }),
      subsonicRequest("getArtists"),
      subsonicRequest("getGenres"),
    ]);

    // Count albums by fetching with large offset to find total
    // Actually, getArtists returns all artists, and getGenres returns all genres
    const artistCount = (artistData.artists?.index || [])
      .reduce((sum, idx) => sum + (idx.artist?.length || 0), 0);
    const genres = genreData.genres?.genre || [];
    const genreCount = genres.length;
    const totalSongs = genres.reduce((sum, g) => sum + (g.songCount || 0), 0);
    const totalAlbums = genres.reduce((sum, g) => sum + (g.albumCount || 0), 0);

    const output = [
      "# Library Stats",
      "",
      `- **Songs:** ${totalSongs.toLocaleString()}`,
      `- **Albums:** ${totalAlbums.toLocaleString()}`,
      `- **Artists:** ${artistCount.toLocaleString()}`,
      `- **Genres:** ${genreCount}`,
    ];

    return {
      contents: [{
        uri: uri.href,
        mimeType: "text/plain",
        text: output.join("\n"),
      }],
    };
  }
);

// Genre listing resource
server.resource(
  "library-genres",
  "lumina://library/genres",
  async (uri) => {
    const data = await subsonicRequest("getGenres");
    const genres = (data.genres?.genre || [])
      .sort((a, b) => (b.songCount || 0) - (a.songCount || 0));

    const output = ["# Genres", ""];
    if (!genres.length) {
      output.push("No genres found.");
    } else {
      genres.forEach((g) => {
        output.push(
          `- **${g.value}** (${g.songCount || 0} songs, ${g.albumCount || 0} albums)`
        );
      });
    }

    return {
      contents: [{
        uri: uri.href,
        mimeType: "text/plain",
        text: output.join("\n"),
      }],
    };
  }
);

// ============ MCP PROMPTS ============

// Guided playlist creation prompt
server.prompt(
  "make-playlist",
  "Create a playlist based on a mood, theme, or description",
  [
    {
      name: "description",
      description: "What kind of playlist (e.g., 'chill jazz for late nights', '90s rock road trip')",
      required: true,
    },
    {
      name: "count",
      description: "Target number of tracks (default 20)",
      required: false,
    },
  ],
  async ({ description, count }) => {
    const trackCount = count || "20";
    return {
      messages: [{
        role: "user",
        content: {
          type: "text",
          text: `Create a playlist based on this description: "${description}"

Target: ${trackCount} tracks.

Steps:
1. Parse the description for genre, mood, era, and artist clues.
2. Use the \`search\` tool to find matching songs and artists.
3. Use \`browse\` with category "genres" to identify relevant genres.
4. Use \`get_random_songs\` with genre and year filters to find candidates.
5. Use \`get_similar_songs\` to expand from the best matches.
6. Curate the best ${trackCount} tracks — avoid duplicates, aim for variety within the theme.
7. Create the playlist using \`create_playlist\` with a fitting name.
8. Return the final playlist with the full track listing.`,
        },
      }],
    };
  }
);

// Music discovery prompt
server.prompt(
  "discover",
  "Find something new to listen to based on your library and taste",
  [
    {
      name: "mood",
      description: "Optional mood or vibe hint (e.g., 'energetic', 'mellow', 'experimental')",
      required: false,
    },
  ],
  async ({ mood }) => {
    const moodHint = mood ? `\nMood hint from user: "${mood}"` : "";
    return {
      messages: [{
        role: "user",
        content: {
          type: "text",
          text: `I want to discover something new to listen to.${moodHint}

Steps:
1. Use \`get_recently_played\` to understand what I've been listening to lately.
2. Use \`get_favorites\` to see what I love.
3. Use \`get_random_songs\` to surface things I might have overlooked.
4. Pick a few interesting tracks and use \`get_similar_songs\` to find related music.
5. Use \`browse\` with category "genres" to find genres I haven't explored much.
6. Present 5-10 recommendations with brief explanations of why each pick fits.
7. Optionally queue them up or create a discovery playlist if I want.`,
        },
      }],
    };
  }
);

// Library summary prompt
server.prompt(
  "library-summary",
  "Get an overview of your music library",
  [],
  async () => ({
    messages: [{
      role: "user",
      content: {
        type: "text",
        text: `Give me an overview of my music library.

Steps:
1. Read the \`lumina://library/stats\` resource for total counts.
2. Read the \`lumina://library/genres\` resource for genre breakdown.
3. Use \`browse\` with type "newest" to see recent additions.
4. Use \`browse\` with type "frequent" to see most-played albums.
5. Use \`get_favorites\` to see starred items.
6. Present a summary covering:
   - Library size (songs, albums, artists)
   - Top genres by song count
   - Recent additions
   - Most-played albums
   - Favorite songs and albums
   - Any interesting patterns (e.g., heavy on one genre, sparse decades, etc.)`,
      },
    }],
  })
);

// Start server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Lumina MCP server running");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
