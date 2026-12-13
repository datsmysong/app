import { FastifyReply, FastifyRequest } from "fastify";
import { caller } from "../lib/auth-utils";

export default async function UnbindServicePOST(
  request: FastifyRequest<{ Params: { uuid: string } }>,
  reply: FastifyReply
) {
  await request.server.store.unbindService(
    caller(request).profileId,
    request.params.uuid
  );
  return reply.code(204).send();
}
