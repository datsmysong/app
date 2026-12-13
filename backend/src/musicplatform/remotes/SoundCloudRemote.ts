import { PlayingJSONTrack } from "commons/backend-types";
import {
  LocalPlayerServerToClientEvents,
  Response,
} from "commons/socket.io-types";
import type Room from "../../socketio/Room";
import { commandAnswer, playbackStateAnswer } from "../../socketio/payloads";
import MusicPlatform from "../MusicPlatform";
import { Remote } from "./Remote";

/** How long the host's player has to answer before the request fails. */
export const LOCAL_PLAYER_TIMEOUT_MS = 5000;

/**
 * Requests waiting for the host's player at once. Each one listens for the
 * socket's `disconnect`: with the two listeners the room adds when the socket
 * joins, this stays under Node's warning threshold of 10 for one event.
 */
export const MAX_PENDING_REQUESTS = 7;

/**
 * What the host's player answers: the same event name as the request. An
 * answer the server is waiting for is not charged to the host's event budget,
 * since the room, not the host, decided to ask.
 */
export const LOCAL_PLAYER_ANSWERS: ReadonlySet<string> = new Set(
  Object.keys({
    "player:playbackStateRequest": true,
    "player:getQueueRequest": true,
    "player:playTrackRequest": true,
    "player:setVolumeRequest": true,
    "player:seekToRequest": true,
    "player:playRequest": true,
    "player:pauseRequest": true,
    "player:previousRequest": true,
    "player:skipRequest": true,
  } satisfies Record<keyof LocalPlayerServerToClientEvents, true>)
);

/** Drives the player running in the host's app, through the host's socket. */
export default class SoundCloudRemote extends Remote {
  room: Room;
  musicPlatform: MusicPlatform;
  private pending = 0;
  /** A read already waiting: one answer serves every caller. */
  private pendingPlaybackState: Promise<Response<PlayingJSONTrack | null>> | null =
    null;

  protected constructor(room: Room, musicPlatform: MusicPlatform) {
    super();
    this.room = room;
    this.musicPlatform = musicPlatform;
  }

  static async createRemote(
    musicPlatform: MusicPlatform,
    room: Room
  ): Promise<Response<Remote>> {
    return { data: new SoundCloudRemote(room, musicPlatform), error: null };
  }

  /**
   * Sends a request to the host's player and waits for its answer, which only
   * that socket can give. It fails when the player does not answer in time,
   * or when the socket disconnects first.
   */
  async emitAndListen<T>(
    event: keyof LocalPlayerServerToClientEvents,
    readAnswer: (answer: unknown) => Response<T>,
    data?: unknown
  ): Promise<Response<T>> {
    const hostSocket = this.room.getHostSocket();
    if (!hostSocket) {
      return { data: null, error: "The host's player is not connected" };
    }
    if (this.pending >= MAX_PENDING_REQUESTS) {
      return { data: null, error: "The host's player is busy" };
    }

    this.pending += 1;
    return new Promise((resolve) => {
      const finish = (response: Response<T>) => {
        this.pending -= 1;
        clearTimeout(timer);
        hostSocket.off(event, onAnswer as never);
        hostSocket.off("disconnect", onDisconnect);
        resolve(response);
      };
      const onAnswer = (answer: unknown) => finish(readAnswer(answer));
      const onDisconnect = () =>
        finish({ data: null, error: "The host's player disconnected" });
      const timer = setTimeout(
        () => finish({ data: null, error: "The host's player did not answer" }),
        LOCAL_PLAYER_TIMEOUT_MS
      );

      hostSocket.once(event, onAnswer as never);
      hostSocket.once("disconnect", onDisconnect);
      hostSocket.emit(event, data as never);
    });
  }

  getPlaybackState(): Promise<Response<PlayingJSONTrack | null>> {
    this.pendingPlaybackState ??= this.emitAndListen(
      "player:playbackStateRequest",
      (answer) => playbackStateAnswer(answer)
    ).finally(() => {
      this.pendingPlaybackState = null;
    });
    return this.pendingPlaybackState;
  }

  async playTrack(trackId: string): Promise<Response<void>> {
    return this.emitAndListen("player:playTrackRequest", commandAnswer, trackId);
  }

  async setVolume(volume: number): Promise<Response<void>> {
    return this.emitAndListen("player:setVolumeRequest", commandAnswer, volume);
  }

  async seekTo(position: number): Promise<Response<void>> {
    return this.emitAndListen("player:seekToRequest", commandAnswer, position);
  }

  async play(): Promise<Response<void>> {
    return this.emitAndListen("player:playRequest", commandAnswer);
  }

  async pause(): Promise<Response<void>> {
    return this.emitAndListen("player:pauseRequest", commandAnswer);
  }

  async previous(): Promise<Response<void>> {
    return this.emitAndListen("player:previousRequest", commandAnswer);
  }

  async next(): Promise<Response<void>> {
    return this.emitAndListen("player:skipRequest", commandAnswer);
  }
}
