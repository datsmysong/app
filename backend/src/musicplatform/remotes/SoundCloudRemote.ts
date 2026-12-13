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

/** Drives the player running in the host's app, through the host's socket. */
export default class SoundCloudRemote extends Remote {
  room: Room;
  musicPlatform: MusicPlatform;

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

    return new Promise((resolve) => {
      const finish = (response: Response<T>) => {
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

  async getPlaybackState(): Promise<Response<PlayingJSONTrack | null>> {
    return this.emitAndListen(
      "player:playbackStateRequest",
      (answer) => playbackStateAnswer(answer)
    );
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
