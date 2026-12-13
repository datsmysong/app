import { FastifyReply, FastifyRequest } from "fastify";
import { caller } from "../lib/auth-utils";
import { ForbiddenError, NotFoundError } from "../lib/errors";
import { roleInRoomOrNotFound } from "../lib/roomRole";

/** The live queue of a room that is playing. */
export default async function RoomIdGET(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply
) {
  const { store, liveRooms } = request.server;

  const { room, role } = await roleInRoomOrNotFound(
    store,
    request.params.id,
    caller(request).profileId
  );
  if (role !== "host" && role !== "member")
    throw new ForbiddenError("You are not in this room");

  const snapshot = liveRooms.snapshot(room.id);
  if (!snapshot) throw new NotFoundError("This room is not playing");
  return reply.send(snapshot);
}
