import type {
  ClientToServerEvents,
  QueueAddResult,
  RoomAdmissionRefusal,
  ServerToClientEvents,
} from "commons/socket.io-types";
import type { FastifyBaseLogger } from "fastify";
import type { IncomingMessage } from "node:http";
import type { Server, ServerOptions } from "socket.io";
import type { GuardedAuthenticator } from "../lib/auth-utils";
import { rawVisitorKey } from "../lib/clientIp";
import {
  AuthenticationError,
  NotFoundError,
  TooManyRequestsError,
} from "../lib/errors";
import type { LiveRooms } from "../lib/liveRooms";
import { roleInRoom } from "../lib/roomRole";
import {
  fixedWindowLimiter,
  roomJoinLimit,
  socketEventBudget,
  socketHandshakeLimit,
  tokenBucket,
} from "../lib/security";
import type { Store } from "../lib/store";
import { LOCAL_PLAYER_ANSWERS } from "../musicplatform/remotes/SoundCloudRemote";
import {
  isFunction,
  isLink,
  positionMs,
  searchText,
  volumePercent,
} from "./payloads";
import type Room from "./Room";
import type { RoomSocketData, TypedSocket } from "./Room";

export type RoomServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  RoomSocketData
>;

/**
 * Rooms are joined at `/room/<id>`, with the id as the database returns it:
 * a lowercase uuid. Any other spelling is no namespace at all.
 */
export const ROOM_NAMESPACE =
  /^\/room\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** Waiting for the auth provider is the longest a join takes. */
const JOIN_TIMEOUT_MS = 10_000;
/** Largest message a client may send: a track's playback state is about 1 KB. */
const MAX_MESSAGE_BYTES = 64 * 1024;
/** When the server could not check who is calling. */
const RETRY_AFTER_FAILURE_SECONDS = 5;
/**
 * A socket is verified once, at its handshake. Closing its connection after
 * this long makes the client reconnect, with a fresh token, and be verified
 * again, so that who left the room or signed out does not stay in it.
 */
const MAX_CONNECTION_AGE_MS = 10 * 60_000;
/** Sockets that joined together do not all reconnect at the same moment. */
const CONNECTION_AGE_JITTER_MS = 60_000;

export const connectionAgeMs = () =>
  MAX_CONNECTION_AGE_MS - Math.random() * CONNECTION_AGE_JITTER_MS;

/** How the socket.io server guards its connections, before any namespace. */
export function socketServerOptions(): Partial<ServerOptions> {
  const allowHandshake = fixedWindowLimiter(socketHandshakeLimit);
  return {
    // Handshakes reach socket.io without going through Fastify and its limits.
    allowRequest: (request: IncomingMessage, callback) => {
      const visitor = rawVisitorKey({
        headers: request.headers,
        remoteAddress: request.socket.remoteAddress,
      });
      const { allowed } = allowHandshake(visitor);
      callback(allowed ? null : "Too many connections, retry later", allowed);
    },
    maxHttpBufferSize: MAX_MESSAGE_BYTES,
    connectTimeout: JOIN_TIMEOUT_MS,
    // A room's namespace goes away with its last socket, so ids nobody can
    // join cannot pile up in memory.
    cleanupEmptyChildNamespaces: true,
  };
}

export type RoomSocketDependencies = {
  authenticate: GuardedAuthenticator;
  store: Store;
  liveRooms: LiveRooms;
  log: FastifyBaseLogger;
  /** How long an admitted socket's connection may last. */
  connectionAgeMs?: () => number;
};

/**
 * Only verified members of an active room join its namespace; the server
 * decides who hosts it. Members queue tracks and vote, as themselves; only
 * the host drives the player.
 */
export function registerRoomSockets(io: RoomServer, deps: RoomSocketDependencies) {
  io.of("/").use((_socket, next) => next(new Error("Invalid namespace")));

  const rooms = io.of(ROOM_NAMESPACE);
  rooms.use(admitMembers(deps));
  const superviseConnection = connectionSupervisor(
    deps.connectionAgeMs ?? connectionAgeMs
  );
  rooms.on("connection", (socket) => {
    superviseConnection(socket);
    joinRoom(socket, deps).catch((error) => {
      deps.log.error({ err: error }, "Joining a room failed");
      socket.emit("room:error", "This room is unavailable, try again later");
      socket.disconnect();
    });
  });
}

/**
 * Closes an admitted socket's connection once it is too old, and a connection
 * left with no room after its client left one: socket.io only closes those
 * that never joined any.
 */
function connectionSupervisor(maxAgeMs: () => number) {
  const roomsJoined = new WeakMap<object, number>();

  return (socket: TypedSocket) => {
    const connection = socket.conn;
    const roomsOn = () => roomsJoined.get(connection) ?? 0;
    roomsJoined.set(connection, roomsOn() + 1);
    const tooOld = setTimeout(() => connection.close(), maxAgeMs()).unref();

    socket.once("disconnect", (reason) => {
      clearTimeout(tooOld);
      roomsJoined.set(connection, roomsOn() - 1);
      if (roomsOn() > 0 || !reason.endsWith("namespace disconnect")) return;
      setTimeout(() => {
        if (roomsOn() === 0) connection.close();
      }, JOIN_TIMEOUT_MS).unref();
    });
  };
}

function roomIdOf(socket: TypedSocket) {
  return ROOM_NAMESPACE.exec(socket.nsp.name)?.[1] ?? null;
}

type Admission =
  | { admitted: true; member: RoomSocketData }
  | { admitted: false; refusal: RoomAdmissionRefusal };

const refused = (refusal: RoomAdmissionRefusal): Admission => ({
  admitted: false,
  refusal,
});

const refusalMessages: Record<RoomAdmissionRefusal["reason"], string> = {
  "signed-out": "Sign in to join this room",
  "not-a-member": "You are not in this room",
  "room-ended": "This room has ended",
  "retry-later": "Too many attempts, retry later",
};

function admitMembers(deps: RoomSocketDependencies) {
  const allowJoin = fixedWindowLimiter(roomJoinLimit);

  return async (socket: TypedSocket, next: (error?: Error) => void) => {
    const admission = await admit(socket, deps, allowJoin).catch(
      (error: unknown): Admission => {
        deps.log.error({ err: error }, "Checking who joins a room failed");
        return refused({
          reason: "retry-later",
          retryAfterSeconds: RETRY_AFTER_FAILURE_SECONDS,
        });
      }
    );
    if (admission.admitted) {
      socket.data = admission.member;
      return next();
    }
    const error = new Error(refusalMessages[admission.refusal.reason]);
    next(Object.assign(error, { data: admission.refusal }));
  };
}

async function admit(
  socket: TypedSocket,
  { authenticate, store, log }: RoomSocketDependencies,
  allowJoin: ReturnType<typeof fixedWindowLimiter>
): Promise<Admission> {
  const visitor = rawVisitorKey({
    headers: socket.handshake.headers,
    remoteAddress: socket.handshake.address,
  });
  const limit = allowJoin(visitor);
  if (!limit.allowed) {
    return refused({
      reason: "retry-later",
      retryAfterSeconds: limit.retryAfterSeconds,
    });
  }

  const roomId = roomIdOf(socket);
  if (!roomId) return refused({ reason: "not-a-member" });
  const token: unknown = socket.handshake.auth?.token;
  if (typeof token !== "string" || token.length === 0) {
    return refused({ reason: "signed-out" });
  }

  try {
    const { profileId } = await authenticate(token, visitor);
    const { room, role } = await roleInRoom(store, roomId, profileId);
    if (room.id !== roomId) return refused({ reason: "not-a-member" });
    if (role !== "host" && role !== "member") {
      return refused({ reason: "not-a-member" });
    }
    if (!room.isActive) return refused({ reason: "room-ended" });
    return { admitted: true, member: { profileId, role } };
  } catch (error) {
    if (error instanceof AuthenticationError) {
      return refused({ reason: "signed-out" });
    }
    if (error instanceof NotFoundError) {
      return refused({ reason: "not-a-member" });
    }
    if (error instanceof TooManyRequestsError) {
      return refused({
        reason: "retry-later",
        retryAfterSeconds: error.retryAfterSeconds,
      });
    }
    // The provider or the database failed: the caller may well be a member.
    log.error({ err: error }, "Checking who joins a room failed");
    return refused({
      reason: "retry-later",
      retryAfterSeconds: RETRY_AFTER_FAILURE_SECONDS,
    });
  }
}

/** An answer the server is waiting for from the host's player. */
function isAwaitedAnswer(socket: TypedSocket, event: string) {
  return LOCAL_PLAYER_ANSWERS.has(event) && socket.listenerCount(event as never) > 0;
}

async function joinRoom(socket: TypedSocket, deps: RoomSocketDependencies) {
  // Until the socket is in its room, nothing handles its events; then it
  // shares its member's budget.
  let budget = tokenBucket(socketEventBudget);
  socket.use(([event], next) => {
    if (isAwaitedAnswer(socket, event) || budget.take()) return next();
    deps.log.warn(
      { roomId: roomIdOf(socket) },
      "A socket sent too many events and was disconnected"
    );
    socket.disconnect();
  });

  const roomId = roomIdOf(socket) as string;
  const opened = await deps.liveRooms.open(roomId);
  if (opened.error !== null) {
    socket.emit("room:error", opened.error);
    socket.disconnect();
    return;
  }
  const room = opened.data;
  if (!socket.connected) return;
  // The host may have ended the room while it opened.
  if (deps.liveRooms.getRoom(roomId) !== room) {
    socket.emit("room:end");
    socket.disconnect();
    return;
  }

  room.attach(socket);
  budget = room.budgetFor(socket.data.profileId);
  socket.emit("queue:update", room.toJSON());
  const playbackState = room.getPlaybackState();
  if (playbackState !== null) {
    socket.emit("player:updatePlaybackState", {
      data: playbackState,
      error: null,
    });
  }

  const on = eventHandlers(socket, deps.log);
  registerMemberEvents(on, socket, room, deps);
  if (socket.data.role === "host") {
    registerHostEvents(on, socket, room, deps.log);
  }
}

/**
 * Registers handlers that take their arguments as `unknown`, since clients
 * may send anything. A handler that throws or rejects is logged, by event
 * name only, and the socket keeps working.
 */
function eventHandlers(socket: TypedSocket, log: FastifyBaseLogger) {
  return (
    event: keyof ClientToServerEvents,
    handler: (...args: unknown[]) => unknown
  ) => {
    socket.on(event, ((...args: unknown[]) => {
      Promise.resolve()
        .then(() => handler(...args))
        .catch((error: unknown) =>
          log.error({ err: error, event }, "A room event failed")
        );
    }) as never);
  };
}

type On = ReturnType<typeof eventHandlers>;

function registerMemberEvents(
  on: On,
  socket: TypedSocket,
  room: Room,
  { store }: RoomSocketDependencies
) {
  const { profileId } = socket.data;

  /**
   * Membership is checked again before each change a member makes, and each
   * search, so who left the room or was banned since joining can no longer
   * change it or reach its streaming service.
   */
  const stillInRoom = async () => {
    const stillThere = await roleInRoom(store, room.id, profileId).then(
      ({ room: stored, role }) =>
        stored.isActive && (role === "host" || role === "member"),
      (error: unknown) => {
        if (error instanceof NotFoundError) return false;
        throw error;
      }
    );
    if (!stillThere) {
      socket.emit("room:error", "You are no longer in this room");
      socket.disconnect();
    }
    return stillThere;
  };

  on("queue:add", async (rawUrl, _ignoredProfileId, done) => {
    const reply = (result: QueueAddResult) => {
      if (isFunction(done)) done(result);
    };
    if (!isLink(rawUrl)) return reply({ added: false, reason: "not-a-track" });
    try {
      if (!(await stillInRoom())) return;
      reply(await room.add(rawUrl, profileId));
    } catch (error) {
      reply({ added: false, reason: "unavailable" });
      throw error;
    }
  });

  on("queue:voteSkip", async (index) => {
    if (typeof index !== "number") return;
    if (!(await stillInRoom())) return;
    const outcome = await room.toggleVoteSkip(index, profileId);
    if (outcome !== "ignored") room.broadcastQueue();
  });

  on("queue:remove", async (index) => {
    const track = room.trackAt(index);
    if (!track || !(await stillInRoom())) return;
    if (room.remove(track, socket.data)) room.broadcastQueue();
  });

  on("queue:removeLink", async (link) => {
    if (!isLink(link) || !(await stillInRoom())) return;
    const track = await room.trackWithLink(link);
    if (track && room.remove(track, socket.data)) room.broadcastQueue();
  });

  on("utils:search", async (text, reply) => {
    if (!isFunction(reply)) return;
    const query = searchText(text);
    if (query === null) return reply([]);
    if (!(await stillInRoom())) return;
    reply(await room.getStreamingService().searchTrack(query));
  });
}

/** Playback control: only the host's sockets get these handlers. */
function registerHostEvents(
  on: On,
  socket: TypedSocket,
  room: Room,
  log: FastifyBaseLogger
) {
  const remote = () => room.getRemote();
  // The player needs a moment to load the next track.
  const refreshSoon = () =>
    setTimeout(() => {
      room.updatePlaybackState().catch((error: unknown) =>
        log.error({ err: error }, "Reading the room's playback state failed")
      );
    }, 1000);

  on("player:playTrack", async (trackId) => {
    if (!isLink(trackId)) return;
    const response = await remote().playTrack(trackId);
    socket.emit("player:playTrack", response);
    if (!response.error) await room.updatePlaybackState();
  });

  on("player:pause", async () => {
    const response = await remote().pause();
    socket.emit("player:pause", response);
    if (!response.error) await room.updatePlaybackState();
  });

  on("player:play", async () => {
    const response = await remote().play();
    socket.emit("player:play", response);
    if (!response.error) await room.updatePlaybackState();
  });

  on("player:skip", async () => {
    const response = await room.skip();
    socket.emit("player:skip", response);
    if (!response.error) refreshSoon();
  });

  on("player:previous", async () => {
    const response = await remote().previous();
    socket.emit("player:previous", response);
    if (!response.error) refreshSoon();
  });

  on("player:setVolume", async (volume) => {
    const percent = volumePercent(volume);
    if (percent === null) return;
    socket.emit("player:setVolume", await remote().setVolume(percent));
  });

  on("player:seekTo", async (position) => {
    const ms = positionMs(position);
    if (ms === null) return;
    const response = await remote().seekTo(ms);
    socket.emit("player:seekTo", response);
    if (!response.error) await room.updatePlaybackState();
  });
}
