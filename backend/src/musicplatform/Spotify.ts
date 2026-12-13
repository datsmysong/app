import { Track } from "@spotify/web-api-ts-sdk";
import { JSONTrack } from "commons/backend-types";
import { spotify } from "../lib/clients";
import MusicPlatform from "./MusicPlatform";
import { Remote } from "./remotes/Remote";
import SpotifyRemote from "./remotes/SpotifyRemote";
import spotifyTrackToJSON from "./spotifyTrackToJSON";
import Room from "../socketio/Room";
import { Response } from "commons/socket.io-types";

export default class Spotify extends MusicPlatform {
  constructor() {
    super(
      /^https?:\/\/open\.spotify\.com\/(?:.*\/)?track\/([a-zA-Z0-9]*)(?:\?.*)?$/i
    );
  }

  async getJsonTrack(id: string): Promise<JSONTrack | null> {
    let data;
    try {
      data = await spotify.tracks.get(id);
    } catch {
      return null;
    }

    return this.toJSON(data);
  }

  toJSON(data: Track): JSONTrack | null {
    return spotifyTrackToJSON(data);
  }

  isClientSide(): boolean {
    return false;
  }

  async getRemote(
    room: Room,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    musicPlatform: MusicPlatform
  ): Promise<Response<Remote>> {
    return await SpotifyRemote.createRemote(room, this);
  }

  async searchTrack(text: string): Promise<JSONTrack[]> {
    try {
      const rawSearch = await spotify.search(text, ["track"]);
      return rawSearch.tracks.items
        .map((rawTracks) => this.toJSON(rawTracks))
        .filter((track) => track !== null) as JSONTrack[];
    } catch (e) {
      console.error(e);
      return [];
    }
  }
}
