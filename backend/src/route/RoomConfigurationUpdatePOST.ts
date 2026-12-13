import { FastifyReply, FastifyRequest } from "fastify";
import { caller } from "../lib/auth-utils";
import { ForbiddenError, NotFoundError } from "../lib/errors";
import { roleInRoomOrNotFound } from "../lib/roomRole";
import type { RoomRules } from "../lib/store";

export const roomRulesSchema = {
  voteSkipping: { type: "boolean" },
  voteSkippingPercentage: { type: "integer", minimum: 0, maximum: 100 },
  maxMusicPerUser: { type: "integer", minimum: 1, maximum: 100 },
  // In seconds: up to a day, for long mixes.
  maxMusicDuration: { type: "integer", minimum: 1, maximum: 86400 },
} as const;

export const roomConfigurationUpdateSchema = {
  params: {
    type: "object",
    required: ["id"],
    properties: { id: { type: "string", format: "uuid" } },
  },
  body: {
    type: "object",
    additionalProperties: false,
    required: Object.keys(roomRulesSchema),
    properties: roomRulesSchema,
  },
} as const;

export default async function RoomConfigurationUpdatePOST(
  request: FastifyRequest<{ Params: { id: string }; Body: RoomRules }>,
  reply: FastifyReply
) {
  const { store } = request.server;
  const { room, role } = await roleInRoomOrNotFound(
    store,
    request.params.id,
    caller(request).profileId
  );
  if (role !== "host")
    throw new ForbiddenError("Only the host can change the room settings");
  if (!room.configurationId)
    throw new NotFoundError("This room has no settings");

  await store.updateRoomConfiguration(room.configurationId, request.body);
  return reply.code(204).send();
}
