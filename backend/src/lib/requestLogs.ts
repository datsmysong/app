import {
  LogController,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";
import { loggableUrl } from "./loggableUrl";

/** Fastify's request serializer, with the query string left out. */
const req = (request: FastifyRequest) => ({
  method: request.method,
  url: loggableUrl(request.url),
  host: request.host,
  remoteAddress: request.ip,
  remotePort: request.socket?.remotePort,
});

/** `logger`, writing requests without their query string. */
export function withLoggableUrls(
  logger: FastifyServerOptions["logger"]
): FastifyServerOptions["logger"] {
  if (!logger) return false;
  const options = logger === true ? {} : logger;
  return { ...options, serializers: { ...options.serializers, req } };
}

/** The messages Fastify writes the raw URL into, without its query string. */
export class LoggableUrlController extends LogController {
  routeNotFound(request: FastifyRequest) {
    if (this.isLogDisabled(request)) return;
    const { method, url } = request.raw;
    request.log.info(`Route ${method}:${loggableUrl(url)} not found`);
  }

  headersAlreadySent(
    _error: Error,
    request: FastifyRequest,
    reply: FastifyReply
  ) {
    if (this.isLogDisabled(request)) return;
    const { method, url } = request.raw;
    reply.log.warn(
      `Reply was already sent, did you forget to "return reply" in the "${loggableUrl(url)}" (${method}) route?`
    );
  }
}
