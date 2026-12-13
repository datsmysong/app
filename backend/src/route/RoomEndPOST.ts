import { FastifyReply, FastifyRequest } from "fastify";
import { caller } from "../lib/auth-utils";
import { ConflictError, ForbiddenError } from "../lib/errors";
import { roleInRoom } from "../lib/roomRole";

export default async function RoomEndPOST(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply
) {
  const { id: roomId } = request.params;
  const { store, liveRooms, io } = request.server;

  const { room, role } = await roleInRoom(
    store,
    roomId,
    caller(request).profileId
  );
  if (role !== "host") throw new ForbiddenError("Only the host can end the room");
  if (!room.isActive) throw new ConflictError("This room has already ended");

  const outcome = await store.endRoom(roomId, liveRooms.playedTracks(roomId));
  if (outcome === "already-ended")
    throw new ConflictError("This room has already ended");
  liveRooms.close(roomId);

  const namespace = io.of(`/room/${roomId}`);
  namespace.emit("room:end");
  namespace.disconnectSockets();

  return reply.code(204).send();
}
