import type { RoomJSON } from "commons/backend-types";
import type { PlayedTrack } from "./store";

/** The rooms playing now, which only live in this process's memory. */
export interface LiveRooms {
  snapshot(roomId: string): RoomJSON | null;
  /** In play order; empty when the room is not live. */
  playedTracks(roomId: string): PlayedTrack[];
  close(roomId: string): void;
}
