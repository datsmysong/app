import { FastifyReply, FastifyRequest } from "fastify";
import { caller } from "../lib/auth-utils";
import { ForbiddenError } from "../lib/errors";
import { roleInRoom } from "../lib/roomRole";

export default async function RoomLeavePOST(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply
) {
  const { id: roomId } = request.params;
  const { profileId } = caller(request);
  const { store } = request.server;

  const { role } = await roleInRoom(store, roomId, profileId);
  if (role === "host")
    throw new ForbiddenError("The host ends the room instead of leaving it");
  if (role !== "member" && role !== "former-member")
    throw new ForbiddenError("You are not in this room");

  await store.leaveRoom(roomId, profileId);
  return reply.code(204).send();
}
