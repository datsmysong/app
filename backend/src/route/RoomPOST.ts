import { FastifyReply, FastifyRequest } from "fastify";
import { caller } from "../lib/auth-utils";
import { BadRequestError, ConflictError } from "../lib/errors";
import { roomRulesSchema } from "./RoomConfigurationUpdatePOST";

interface CreateRoomBody {
  name: string;
  code: string;
  service: string;
  voteSkipping: boolean;
  voteSkippingNeeded: number;
  maxMusicPerUser: number;
  maxMusicDuration: number;
}

/** The database allows 1 to 64 characters; blank is no name or code at all. */
const roomTextSchema = {
  type: "string",
  minLength: 1,
  maxLength: 64,
  pattern: "\\S",
} as const;

export const createRoomSchema = {
  body: {
    type: "object",
    required: [
      "name",
      "code",
      "service",
      "voteSkipping",
      "voteSkippingNeeded",
      "maxMusicPerUser",
      "maxMusicDuration",
    ],
    properties: {
      name: roomTextSchema,
      code: roomTextSchema,
      service: { type: "string", format: "uuid" },
      voteSkipping: roomRulesSchema.voteSkipping,
      voteSkippingNeeded: roomRulesSchema.voteSkippingPercentage,
      maxMusicPerUser: roomRulesSchema.maxMusicPerUser,
      maxMusicDuration: roomRulesSchema.maxMusicDuration,
    },
  },
} as const;

export default async function RoomPOST(
  request: FastifyRequest<{ Body: CreateRoomBody }>,
  reply: FastifyReply
) {
  const { body } = request;
  const result = await request.server.store.createRoom({
    name: body.name,
    code: body.code,
    serviceId: body.service,
    hostProfileId: caller(request).profileId,
    voteSkipping: body.voteSkipping,
    voteSkippingPercentage: body.voteSkippingNeeded,
    maxMusicPerUser: body.maxMusicPerUser,
    maxMusicDuration: body.maxMusicDuration,
  });

  if (result.outcome === "code-taken")
    throw new ConflictError("This room code is already used");
  if (result.outcome === "unknown-service")
    throw new BadRequestError("Unknown streaming service");

  return reply.code(201).send({ data: { room_id: result.roomId } });
}
