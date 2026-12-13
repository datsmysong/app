import fastifyCookie from "@fastify/cookie";
import fastifyCors from "@fastify/cors";
import fastifyHelmet from "@fastify/helmet";
import fastifyRateLimit from "@fastify/rate-limit";
import fastify, {
  FastifyError,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  FastifyServerOptions,
} from "fastify";
import { Server } from "socket.io";
import authRoutes from "./authRoutes";
import {
  registerRoomSockets,
  socketServerOptions,
  type RoomServer,
} from "./socketio/roomSockets";
import {
  authenticateRequest,
  limitRejectedTokens,
  type Authenticator,
} from "./lib/auth-utils";
import { createAccountLinks, type AccountLinks } from "./lib/accountLinks";
import { isTrustedProxy } from "./lib/clientIp";
import { LoggableUrlController, withLoggableUrls } from "./lib/requestLogs";
import { HttpError, TooManyRequestsError } from "./lib/errors";
import {
  apiHelmet,
  keepHtmlUntransformed,
  rejectedTokenLimit,
  userRateLimit,
  visitorRateLimit,
} from "./lib/security";
import type { LiveRooms } from "./lib/liveRooms";
import type { Store } from "./lib/store";
import type { FindTrack } from "./lib/tracks";
import {
  AuthLinkCallbackGET,
  AuthLinkCompletePOST,
  AuthLinkStartPOST,
  linkCallbackOptions,
  linkCompleteSchema,
  linkStartSchema,
} from "./route/AuthLink";
import BoundServicesGET from "./route/BoundServicesGET";
import RecentMusicsGET from "./route/RecentMusicsGET";
import RoomConfigurationUpdatePOST, {
  roomConfigurationUpdateSchema,
} from "./route/RoomConfigurationUpdatePOST";
import RoomEndPOST from "./route/RoomEndPOST";
import RoomGET from "./route/RoomGET";
import RoomIdGET from "./route/RoomIdGET";
import RoomLeavePOST from "./route/RoomLeavePOST";
import RoomPOST, { createRoomSchema } from "./route/RoomPOST";
import StreamingServicesGET from "./route/StreamingServicesGET";
import UnbindServicePOST from "./route/UnbindServicePOST";

export interface AppDependencies {
  authenticate: Authenticator;
  store: Store;
  liveRooms: LiveRooms;
  findTrack: FindTrack;
  corsOrigins: (string | boolean)[];
  cookieSecret: string;
  /** Account links in progress; tests pass their own to control time. */
  accountLinks?: AccountLinks;
  logger?: FastifyServerOptions["logger"];
  /** How long a room socket's connection may last before it is verified again. */
  socketConnectionAgeMs?: () => number;
}

export function buildApp(deps: AppDependencies): FastifyInstance {
  const app = fastify({
    routerOptions: {
      ignoreTrailingSlash: true,
      ignoreDuplicateSlashes: true,
    },
    trustProxy: isTrustedProxy,
    logger: withLoggableUrls(deps.logger),
    logController: new LoggableUrlController(),
  });

  app.decorate(
    "authenticate",
    limitRejectedTokens(deps.authenticate, rejectedTokenLimit)
  );
  app.decorate("store", deps.store);
  app.decorate("liveRooms", deps.liveRooms);
  app.decorate("findTrack", deps.findTrack);
  app.decorate("accountLinks", deps.accountLinks ?? createAccountLinks());
  app.decorateRequest("verifiedUser", null);
  const io: RoomServer = new Server(app.server, {
    ...socketServerOptions(),
    cors: {
      origin: deps.corsOrigins,
      methods: ["GET", "POST"],
      credentials: true,
    },
  });
  app.decorate("io", io);
  registerRoomSockets(io, {
    authenticate: app.authenticate,
    store: deps.store,
    liveRooms: deps.liveRooms,
    log: app.log,
    connectionAgeMs: deps.socketConnectionAgeMs,
  });
  app.addHook("preClose", (done) => {
    // Fastify waits for open connections before closing. Closing socket.io's
    // engine drops every client, whichever namespace (such as /room/<id>) it
    // joined or left.
    app.io.engine.close();
    done();
  });
  app.addHook("onClose", (instance, done) => {
    instance.io.close();
    done();
  });

  app.setErrorHandler(replyWithSafeError);
  app.addHook("onSend", keepHtmlUntransformed);

  // Plugins hook into each route as it is declared, so they load before any route.
  app.register(fastifyRateLimit, visitorRateLimit);
  app.register(fastifyHelmet, apiHelmet);
  app.register(fastifyCookie, {
    secret: deps.cookieSecret,
    hook: "onRequest",
    parseOptions: {},
  });
  app.register(fastifyCors, {
    origin: deps.corsOrigins,
    methods: ["GET", "PUT", "POST", "DELETE", "OPTIONS"],
    credentials: true,
  });

  app.register(publicRoutes);
  app.register(signedInRoutes);

  return app;
}

function publicRoutes(app: FastifyInstance, _: unknown, done: () => void) {
  app.get("/health", (_request, reply) => reply.send({ status: "ok" }));
  app.get("/streaming-services", StreamingServicesGET);

  // Providers redirect the browser here, without a bearer token: the link's
  // state says whose account it is. SoundCloud only redirects to the root.
  app.get("/", linkCallbackOptions, AuthLinkCallbackGET("soundcloud"));
  app.get(
    "/auth/callback/bind/spotify",
    linkCallbackOptions,
    AuthLinkCallbackGET("spotify")
  );
  app.register(authRoutes, { prefix: "/auth" });
  done();
}

const roomParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", format: "uuid" } },
} as const;

function signedInRoutes(app: FastifyInstance, _: unknown, done: () => void) {
  app.addHook("preValidation", authenticateRequest);
  const countForUser = app.createRateLimit(userRateLimit);
  app.addHook("preValidation", async (request) => {
    const limit = await countForUser(request);
    if (limit.isAllowed || !limit.isExceeded) return;
    throw new TooManyRequestsError(limit.ttlInSeconds);
  });

  app.get("/user/bound", BoundServicesGET);
  app.delete(
    "/streaming-service/:uuid",
    {
      schema: {
        params: {
          type: "object",
          required: ["uuid"],
          properties: { uuid: { type: "string", format: "uuid" } },
        },
      },
    },
    UnbindServicePOST
  );
  app.get("/recent-musics", RecentMusicsGET);
  app.post(
    "/auth/link/:service/start",
    { schema: linkStartSchema },
    AuthLinkStartPOST
  );
  app.post(
    "/auth/link/complete",
    { schema: linkCompleteSchema },
    AuthLinkCompletePOST
  );

  app.post("/rooms/create", { schema: createRoomSchema }, RoomPOST);
  const room = { schema: { params: roomParamsSchema } };
  app.get("/room/:id", room, RoomGET);
  app.get("/roomStorage/:id", room, RoomIdGET);
  app.post("/room/:id/leave", room, RoomLeavePOST);
  app.post("/room/:id/end", room, RoomEndPOST);
  app.post(
    "/room/:id/configuration",
    { schema: roomConfigurationUpdateSchema },
    RoomConfigurationUpdatePOST
  );
  done();
}

/** Clients learn what went wrong on their side; the rest stays in the logs. */
function replyWithSafeError(
  error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply
) {
  if (error instanceof TooManyRequestsError) {
    reply.header("retry-after", error.retryAfterSeconds);
  }
  if (error instanceof HttpError) {
    return reply.code(error.statusCode).send({ error: error.message });
  }
  // Fastify's own client errors: validation, malformed JSON, rate limit…
  const status = error.statusCode ?? 500;
  if (status >= 400 && status < 500) {
    return reply.code(status).send({ error: error.message });
  }
  request.log.error({ err: error }, "Request failed");
  return reply.code(500).send({ error: "Something went wrong on our side" });
}
