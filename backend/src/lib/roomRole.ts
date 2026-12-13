import { NotFoundError } from "./errors";
import type { Store, StoredRoom } from "./store";

/**
 * - `member`: in the room now.
 * - `former-member`: left it; can still read its history.
 * - `banned`: removed by the host; can read nothing.
 */
export type RoomRole =
  | "host"
  | "member"
  | "former-member"
  | "banned"
  | "stranger";

/** Throws `NotFoundError` when the room does not exist. */
export async function roleInRoom(
  store: Store,
  roomId: string,
  profileId: string
): Promise<{ room: StoredRoom; role: RoomRole }> {
  const room = await store.findRoom(roomId);
  if (!room) throw new NotFoundError("Room not found");
  if (room.hostProfileId === profileId) return { room, role: "host" };

  const member = await store.findRoomMember(roomId, profileId);
  if (!member) return { room, role: "stranger" };
  if (member.banned) return { room, role: "banned" };
  return { room, role: member.hasLeft ? "former-member" : "member" };
}
