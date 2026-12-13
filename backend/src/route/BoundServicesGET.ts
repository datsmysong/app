import { FastifyReply, FastifyRequest } from "fastify";
import { caller } from "../lib/auth-utils";

/** Which streaming services the caller has bound, never their tokens. */
export default async function BoundServicesGET(
  request: FastifyRequest,
  reply: FastifyReply
) {
  const serviceIds = await request.server.store.boundServiceIds(
    caller(request).profileId
  );
  return reply.send(serviceIds.map((serviceId) => ({ service_id: serviceId })));
}
