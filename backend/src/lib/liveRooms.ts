import type { RoomJSON } from "commons/backend-types";
import type { Response } from "commons/socket.io-types";
import type Room from "../socketio/Room";
import type { PlayedTrack } from "./store";

/** The rooms playing now, which only live in this process's memory. */
export interface LiveRooms {
  snapshot(roomId: string): RoomJSON | null;
  /** In play order; empty when the room is not live. */
  playedTracks(roomId: string): PlayedTrack[];
  /** Ends the room for everyone connected to it. */
  close(roomId: string): void;
  /** The live room, opened from the database when it is not live yet. */
  open(roomId: string): Promise<Response<Room>>;
  getRoom(roomId: string): Room | null;
}
