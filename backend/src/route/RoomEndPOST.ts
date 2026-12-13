import { FastifyReply, FastifyRequest } from "fastify";
import { caller } from "../lib/auth-utils";
import { ConflictError, ForbiddenError } from "../lib/errors";
import { roleInRoomOrNotFound } from "../lib/roomRole";

export default async function RoomEndPOST(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply
) {
  const { store, liveRooms, io } = request.server;

  const { room, role } = await roleInRoomOrNotFound(
    store,
    request.params.id,
    caller(request).profileId
  );
  if (role !== "host") throw new ForbiddenError("Only the host can end the room");
  if (!room.isActive) throw new ConflictError("This room has already ended");

  const ending = await store.endRoom(room.id, liveRooms.playedTracks(room.id));
  if (ending.outcome === "already-ended")
    throw new ConflictError("This room has already ended");
  if (ending.outcome === "ended-without-history") {
    request.log.error(
      { err: ending.error, roomId: room.id },
      "The room ended without saving its history"
    );
  }
  liveRooms.close(room.id);

  const namespace = io.of(`/room/${room.id}`);
  namespace.emit("room:end");
  namespace.disconnectSockets();

  return reply.code(204).send();
}
