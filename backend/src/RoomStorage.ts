import type { RoomJSON } from "commons/backend-types";
import type { Response } from "commons/socket.io-types";
import type { LiveRooms } from "./lib/liveRooms";
import Deezer from "./musicplatform/Deezer";
import MusicPlatform from "./musicplatform/MusicPlatform";
import SoundCloud from "./musicplatform/SoundCloud";
import Spotify from "./musicplatform/Spotify";
import { QueueableRemote } from "./musicplatform/remotes/Remote";
import Room from "./socketio/Room";
import type { RoomCatalog } from "./socketio/roomCatalog";

export const STREAMING_SERVICES = {
  Spotify: "a2d17b25-d87e-42af-9e79-fd4df6b59222",
  SoundCloud: "c99631a2-f06c-4076-80c2-13428944c3a8",
  Deezer: "4f619f5d-4028-4724-87c4-f440df4659fe",
};
const MUSIC_ENDING_SOON_DELAY = 10000;
/** Remote players are asked at most this often, to spare their APIs. */
const REMOTE_POLL_INTERVAL_MS = 5000;

export function getMusicPlatform(serviceId: string): MusicPlatform | null {
  switch (serviceId) {
    case STREAMING_SERVICES["Spotify"]:
      return new Spotify();
    case STREAMING_SERVICES["SoundCloud"]:
      return new SoundCloud();
    case STREAMING_SERVICES["Deezer"]:
      return new Deezer();
  }

  return null;
}

export type RoomStorageDependencies = {
  catalog: RoomCatalog;
  platformFor: (serviceId: string) => MusicPlatform | null;
  log?: { error(details: object, message: string): void };
  pollIntervalMs?: number;
};

/** The rooms playing in this process, and the timer that follows their players. */
export default class RoomStorage implements LiveRooms {
  private readonly rooms = new Map<string, Room>();
  /**
   * Rooms being opened, so that members connecting together share one. A
   * room closed meanwhile leaves this map, and its opening is discarded.
   */
  private readonly opening = new Map<string, Promise<Response<Room>>>();
  /** Rooms whose player is being asked for its state. */
  private readonly polling = new Set<string>();
  /** Rooms whose track ends soon, with the timer that plays the next one. */
  private readonly endingSoon = new Map<string, NodeJS.Timeout>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: RoomStorageDependencies) {}

  start() {
    this.timer ??= setInterval(
      () => this.rooms.forEach((room) => this.poll(room)),
      this.deps.pollIntervalMs ?? 1000
    );
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.endingSoon.forEach((timer) => clearTimeout(timer));
    this.endingSoon.clear();
  }

  /** The live room, opened from the database if it is not live yet. */
  open(roomId: string): Promise<Response<Room>> {
    const live = this.rooms.get(roomId);
    if (live) return Promise.resolve({ data: live, error: null });

    const pending = this.opening.get(roomId);
    if (pending) return pending;

    const opening: Promise<Response<Room>> = this.load(roomId)
      .then((opened): Response<Room> => {
        if (this.opening.get(roomId) === opening) {
          if (opened.data) this.rooms.set(roomId, opened.data);
          return opened;
        }
        opened.data?.end();
        return { data: null, error: "Room not found" };
      })
      .finally(() => {
        if (this.opening.get(roomId) === opening) this.opening.delete(roomId);
      });
    this.opening.set(roomId, opening);
    return opening;
  }

  private async load(roomId: string): Promise<Response<Room>> {
    const settings = await this.deps.catalog.liveRoom(roomId);
    if (!settings) return { data: null, error: "Room not found" };
    const platform = this.deps.platformFor(settings.serviceId);
    if (!platform)
      return { data: null, error: "This room's streaming service is not supported" };

    return Room.open(roomId, platform, this.deps.catalog);
  }

  getRoom(roomId: string): Room | null {
    return this.rooms.get(roomId) ?? null;
  }

  snapshot(roomId: string): RoomJSON | null {
    return this.rooms.get(roomId)?.toJSON() ?? null;
  }

  playedTracks(roomId: string) {
    return (this.rooms.get(roomId)?.getHistory() ?? []).map(
      ({ url, addedBy }) => ({ url, addedBy })
    );
  }

  /** Ends the room for everyone connected, and forgets it. */
  close(roomId: string) {
    this.rooms.get(roomId)?.end();
    this.rooms.delete(roomId);
    this.opening.delete(roomId);
    clearTimeout(this.endingSoon.get(roomId));
    this.endingSoon.delete(roomId);
  }

  /** Follows one room's player. A room still waiting for its player is skipped. */
  private async poll(room: Room) {
    if (this.polling.has(room.id)) return;
    this.polling.add(room.id);
    try {
      await this.followPlayer(room);
    } catch (error) {
      (this.deps.log ?? console).error(
        { err: error, roomId: room.id },
        "Following the room's player failed"
      );
    } finally {
      this.polling.delete(room.id);
    }
  }

  private async followPlayer(room: Room) {
    const remote = room.getRemote();

    const lastKnownPlaybackState = room.getPlaybackState();
    if (
      lastKnownPlaybackState !== null &&
      !room.getStreamingService().isClientSide() &&
      Date.now() - lastKnownPlaybackState.updated_at < REMOTE_POLL_INTERVAL_MS
    ) {
      return;
    }

    const newPlaybackStateResponse = await remote.getPlaybackState();
    // The room may have ended while its player answered.
    if (this.rooms.get(room.id) !== room) return;
    // The host's player did not answer: what plays is unknown, so nothing changes.
    if (newPlaybackStateResponse.data === null && !room.provesIdle(newPlaybackStateResponse)) {
      return;
    }
    room.broadcastPlaybackState(newPlaybackStateResponse);

    const newPlaybackState = newPlaybackStateResponse.data;
    room.setPlaybackState(newPlaybackState);

    if (!newPlaybackState) {
      if (room.size() > 0 && room.getStreamingService().isClientSide()) {
        await room.playNext();
      }
      return;
    }

    const remainingTime =
      newPlaybackState.duration - newPlaybackState.currentTime;

    if (
      remainingTime < MUSIC_ENDING_SOON_DELAY &&
      !this.endingSoon.has(room.id) &&
      !(remote instanceof QueueableRemote)
    ) {
      this.endingSoon.set(
        room.id,
        setTimeout(() => {
          this.endingSoon.delete(room.id);
          if (!newPlaybackState.isPlaying) return;

          room.playNext().catch((error: unknown) =>
            (this.deps.log ?? console).error(
              { err: error, roomId: room.id },
              "Playing the room's next track failed"
            )
          );
        }, remainingTime)
      );
    }

    const previousPlaybackState = room.getPreviousPlaybackState();

    // When the track changes, the next one goes to the player's own queue.
    if (
      newPlaybackState.url !== previousPlaybackState?.url &&
      remote instanceof QueueableRemote
    ) {
      let nextTrack = room.getQueue().at(0);

      // The player started the track it had queued: it is no longer next.
      if (nextTrack?.url === newPlaybackState.url) {
        room.recordPlayed(nextTrack);
        room.takeNext();
        nextTrack = room.getQueue().at(0);
      }
      if (nextTrack) await remote.addToQueue(nextTrack.url);
    }
  }
}
