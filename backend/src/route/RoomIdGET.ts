import { FastifyReply, FastifyRequest } from "fastify";
import { caller } from "../lib/auth-utils";
import { ForbiddenError, NotFoundError } from "../lib/errors";
import { roleInRoom } from "../lib/roomRole";

/** The live queue of a room that is playing. */
export default async function RoomIdGET(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply
) {
  const { id: roomId } = request.params;
  const { store, liveRooms } = request.server;

  const { role } = await roleInRoom(store, roomId, caller(request).profileId);
  if (role !== "host" && role !== "member")
    throw new ForbiddenError("You are not in this room");

  const snapshot = liveRooms.snapshot(roomId);
  if (!snapshot) throw new NotFoundError("This room is not playing");
  return reply.send(snapshot);
}
