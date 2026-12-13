import { FastifyReply, FastifyRequest } from "fastify";

export default async function StreamingServicesGET(
  request: FastifyRequest,
  reply: FastifyReply
) {
  return reply.send(await request.server.store.streamingServices());
}
