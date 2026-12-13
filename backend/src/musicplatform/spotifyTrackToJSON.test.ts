import assert from "node:assert/strict";
import { test } from "node:test";
import type { Track } from "@spotify/web-api-ts-sdk";
import spotifyTrackToJSON from "./spotifyTrackToJSON";

function spotifyTrack(overrides: Record<string, unknown> = {}): Track {
  return {
    name: "Song",
    uri: "spotify:track:abc",
    duration_ms: 200000,
    external_urls: { spotify: "https://open.spotify.com/track/abc" },
    artists: [{ name: "First" }, { name: "Second" }],
    album: {
      name: "Album",
      images: [
        { url: "https://i.scdn.co/image/large", width: 640, height: 640 },
        { url: "https://i.scdn.co/image/small", width: 64, height: 64 },
        { url: "https://i.scdn.co/image/tiny", width: 32, height: 32 },
      ],
    },
    ...overrides,
  } as unknown as Track;
}

test("maps a full track, picking the smallest artwork at least 46px wide", () => {
  assert.deepEqual(spotifyTrackToJSON(spotifyTrack()), {
    url: "https://open.spotify.com/track/abc",
    title: "Song",
    duration: 200000,
    artistsName: "First, Second",
    albumName: "Album",
    imgUrl: "https://i.scdn.co/image/small",
    genres: [],
    id: "spotify:track:abc",
  });
});

test("skips artwork narrower than 46px even when it comes first", () => {
  const track = spotifyTrack({
    album: {
      name: "Album",
      images: [
        { url: "https://i.scdn.co/image/tiny", width: 32, height: 32 },
        { url: "https://i.scdn.co/image/large", width: 640, height: 640 },
        { url: "https://i.scdn.co/image/small", width: 64, height: 64 },
      ],
    },
  });
  assert.equal(spotifyTrackToJSON(track)?.imgUrl, "https://i.scdn.co/image/small");
});

test("keeps a track whose album has no artwork, with an empty image", () => {
  const track = spotifyTrack({ album: { name: "Album", images: [] } });
  assert.equal(spotifyTrackToJSON(track)?.imgUrl, "");
});

test("returns null for an object without album", () => {
  assert.equal(spotifyTrackToJSON(spotifyTrack({ album: undefined })), null);
});

test("returns null when the lookup returns nothing", () => {
  assert.equal(spotifyTrackToJSON(null), null);
  assert.equal(spotifyTrackToJSON(undefined), null);
});
