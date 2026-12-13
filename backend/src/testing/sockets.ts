import type { JSONTrack, PlayingJSONTrack, RoomJSON } from "commons/backend-types";
import type {
  ClientToServerEvents,
  Response,
  RoomAdmissionRefusal,
  ServerToClientEvents,
} from "commons/socket.io-types";
import type { AddressInfo } from "node:net";
import {
  io as connect,
  Manager,
  type ManagerOptions,
  type Socket,
  type SocketOptions,
} from "socket.io-client";
import RoomStorage from "../RoomStorage";
import type { RoomRules } from "../lib/store";
import MusicPlatform from "../musicplatform/MusicPlatform";
import { QueueableRemote, type Remote } from "../musicplatform/remotes/Remote";
import SoundCloudRemote from "../musicplatform/remotes/SoundCloudRemote";
import type Room from "../socketio/Room";
import type { RoomCatalog } from "../socketio/roomCatalog";
import { fakeAuthenticator, ids, testApp } from "./fakes";

export type ClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

/** Tracks are `https://tracks.example/track/<id>`; `long` lasts ten minutes. */
export const trackUrl = (id: string) => `https://tracks.example/track/${id}`;

/** Stands in for a streaming service's API: records what it was asked to do. */
export class RecordingRemote extends QueueableRemote {
  readonly calls: string[] = [];
  /** Set to make the player refuse tracks, like Spotify with no active device. */
  playTrackError: string | null = null;
  playing: PlayingJSONTrack | null = {
    ...track("playing"),
    addedBy: "",
    votes: [],
    currentTime: 0,
    isPlaying: true,
    updated_at: Date.now(),
  };
  private record(call: string): Promise<Response<void>> {
    this.calls.push(call);
    return Promise.resolve({ data: undefined, error: null });
  }
  async getPlaybackState(): Promise<Response<PlayingJSONTrack | null>> {
    return { data: this.playing, error: null };
  }
  async playTrack(id: string): Promise<Response<void>> {
    await this.record(`playTrack ${id}`);
    if (this.playTrackError === null) return { data: undefined, error: null };
    return { data: null, error: this.playTrackError };
  }
  setVolume(volume: number) {
    return this.record(`setVolume ${volume}`);
  }
  seekTo(position: number) {
    return this.record(`seekTo ${position}`);
  }
  play() {
    return this.record("play");
  }
  pause() {
    return this.record("pause");
  }
  previous() {
    return this.record("previous");
  }
  next() {
    return this.record("next");
  }
  addToQueue(id: string) {
    return this.record(`addToQueue ${id}`);
  }
  async getQueue(): Promise<Response<JSONTrack[]>> {
    return { data: [], error: null };
  }
}

function track(id: string): JSONTrack {
  const url = trackUrl(id);
  return {
    id: url,
    url,
    title: `Track ${id}`,
    duration: id === "long" ? 600_000 : 180_000,
    artistsName: "Artist",
    albumName: "Album",
    imgUrl: "https://tracks.example/cover.jpg",
    genres: [],
  };
}

/**
 * A streaming service either driven by the server (like Spotify), through a
 * `RecordingRemote`, or played by the host's app (like SoundCloud).
 */
export class FakePlatform extends MusicPlatform {
  readonly searches: string[] = [];
  /** Links looked up in the catalog. */
  readonly lookups: string[] = [];
  constructor(
    private readonly player: "server" | "host-app",
    readonly remote = new RecordingRemote()
  ) {
    super(/^https:\/\/tracks\.example\/track\/([a-z0-9-]+)$/);
  }
  async getJsonTrack(id: string) {
    this.lookups.push(id);
    return id === "missing" ? null : track(id);
  }
  async searchTrack(text: string) {
    this.searches.push(text);
    if (text === "explode") throw new Error("search failed");
    return [track("found")];
  }
  isClientSide() {
    return this.player === "host-app";
  }
  toJSON(): JSONTrack | null {
    return null;
  }
  async getRemote(room: Room): Promise<Response<Remote>> {
    if (this.player === "host-app") return SoundCloudRemote.createRemote(this, room);
    return { data: this.remote, error: null };
  }
}

export const defaultRules: RoomRules = {
  voteSkipping: true,
  voteSkippingPercentage: 70,
  maxMusicPerUser: 5,
  maxMusicDuration: 300,
};

/** The room of `fakeStore`, live, with Alice hosting and Bob in it. */
export async function liveRoomServer({
  player = "server",
  pollIntervalMs,
  connectionAgeMs,
}: {
  player?: "server" | "host-app";
  pollIntervalMs?: number;
  connectionAgeMs?: number;
} = {}) {
  const platform = new FakePlatform(player);
  const rules = { ...defaultRules };
  const counts = { members: 2 };
  let isActive = () => true;
  const catalog: RoomCatalog = {
    async liveRoom(roomId) {
      return roomId === ids.room && isActive() ? { serviceId: "fake", rules } : null;
    },
    async memberCount() {
      return counts.members;
    },
  };
  const liveRooms = new RoomStorage({
    catalog,
    platformFor: () => platform,
    pollIntervalMs,
  });
  const revoked = new Set<string>();
  const fakes = testApp({
    liveRooms,
    authenticate: fakeAuthenticator(revoked),
    socketConnectionAgeMs:
      connectionAgeMs === undefined ? undefined : () => connectionAgeMs,
  });
  isActive = () => fakes.room.isActive;

  await fakes.app.listen({ port: 0, host: "127.0.0.1" });
  const { port } = fakes.app.server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  const sockets: ClientSocket[] = [];

  return {
    ...fakes,
    url,
    platform,
    remote: platform.remote,
    rules,
    counts,
    liveRooms,
    /** Signs a token out: the auth provider no longer knows it. */
    revoke(token: string) {
      revoked.add(token);
    },
    /** A client of the room namespace, not yet connected. */
    client(
      auth: object | undefined,
      namespace = `/room/${ids.room}`,
      options: Partial<ManagerOptions & SocketOptions> = {}
    ) {
      const socket: ClientSocket = connect(url + namespace, {
        auth: auth as Record<string, unknown>,
        transports: ["websocket"],
        reconnection: false,
        forceNew: true,
        autoConnect: false,
        ...options,
      });
      sockets.push(socket);
      return socket;
    },
    /** One connection for many namespaces, as the app's own client makes. */
    manager() {
      return new Manager(url, {
        transports: ["websocket"],
        reconnection: false,
        autoConnect: false,
      });
    },
    async close() {
      sockets.forEach((socket) => socket.disconnect());
      liveRooms.stop();
      await fakes.app.close();
    },
  };
}

export type LiveRoomServer = Awaited<ReturnType<typeof liveRoomServer>>;

/** Connects and resolves with the first queue the server sends. */
export function join(socket: ClientSocket): Promise<RoomJSON> {
  return new Promise((resolve, reject) => {
    socket.once("queue:update", (room) => resolve(room as RoomJSON));
    socket.once("connect_error", reject);
    socket.connect();
  });
}

/** Connects and resolves with why the server refused, or rejects if it accepted. */
export function refusal(
  socket: ClientSocket
): Promise<{ message: string; data?: RoomAdmissionRefusal; queueSeen: boolean }> {
  return new Promise((resolve, reject) => {
    let queueSeen = false;
    socket.on("queue:update", () => (queueSeen = true));
    socket.once("connect", () => reject(new Error("The server accepted the socket")));
    socket.once("connect_error", (error) => {
      const { data } = error as Error & { data?: RoomAdmissionRefusal };
      // Leave time for anything the server might still send.
      setTimeout(() => resolve({ message: error.message, data, queueSeen }), 50);
    });
    socket.connect();
  });
}

export function nextEvent<T = unknown>(
  socket: ClientSocket,
  event: string,
  timeoutMs = 2000
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`No ${event} within ${timeoutMs} ms`)),
      timeoutMs
    );
    (socket as Socket).once(event, (value: T) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

/** Resolves with the events the socket got while `ms` passed. */
export function eventsDuring(
  socket: ClientSocket,
  ms: number
): Promise<string[]> {
  const seen: string[] = [];
  const record = (event: string) => seen.push(event);
  socket.onAny(record);
  return new Promise((resolve) =>
    setTimeout(() => {
      socket.offAny(record);
      resolve(seen);
    }, ms)
  );
}

/** A round trip through the room's handlers, proving the socket still works. */
export function search(socket: ClientSocket, text = "hello"): Promise<JSONTrack[]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("No search result")), 2000);
    socket.emit("utils:search", text, (tracks) => {
      clearTimeout(timer);
      resolve(tracks);
    });
  });
}
