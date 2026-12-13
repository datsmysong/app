import { FastifyReply, FastifyRequest } from "fastify";
import { caller } from "../lib/auth-utils";
import { ForbiddenError } from "../lib/errors";
import { roleInRoomOrNotFound } from "../lib/roomRole";

export default async function RoomLeavePOST(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply
) {
  const { profileId } = caller(request);
  const { store, liveRooms } = request.server;

  const { room, role } = await roleInRoomOrNotFound(store, request.params.id, profileId);
  if (role === "host")
    throw new ForbiddenError("The host ends the room instead of leaving it");
  if (role === "banned") throw new ForbiddenError("You are not in this room");

  await store.leaveRoom(room.id, profileId);
  liveRooms.getRoom(room.id)?.dropMember(profileId);
  return reply.code(204).send();
}
