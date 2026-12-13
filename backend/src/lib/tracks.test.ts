import assert from "node:assert/strict";
import { test } from "node:test";
import type MusicPlatform from "../musicplatform/MusicPlatform";
import { trackFromUrl } from "./tracks";

test("a stored track URL is looked up by the id it contains", async () => {
  const lookedUp: string[] = [];
  const platform = {
    trackIdFromUrl: (url: URL) => url.pathname.split("/").pop(),
    getJsonTrack: async (id: string) => {
      lookedUp.push(id);
      return null;
    },
  } as unknown as MusicPlatform;

  await trackFromUrl(platform, "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC");
  assert.deepEqual(lookedUp, ["4uLU6hMCjMI75M1A2tKUQC"]);
});

test("a stored value that is not a URL finds nothing", async () => {
  const platform = {
    getJsonTrack: async () => assert.fail("must not look it up"),
  } as unknown as MusicPlatform;
  assert.equal(await trackFromUrl(platform, "4uLU6hMCjMI75M1A2tKUQC"), null);
});
