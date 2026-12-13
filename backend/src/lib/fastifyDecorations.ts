// buildApp registers @fastify/cookie, which adds `request.cookies` and
// `reply.setCookie` to these types.
import type {} from "@fastify/cookie";
import type { RoomServer } from "../socketio/roomSockets";
import type { AccountLinks } from "./accountLinks";
import type { GuardedAuthenticator, VerifiedUser } from "./auth-utils";
import type { LiveRooms } from "./liveRooms";
import type { Store } from "./store";
import type { FindTrack } from "./tracks";

// What `buildApp` decorates the server and its requests with.
declare module "fastify" {
  interface FastifyInstance {
    io: RoomServer;
    /** Verifies a token for a visitor: see `GuardedAuthenticator`. */
    authenticate: GuardedAuthenticator;
    store: Store;
    liveRooms: LiveRooms;
    findTrack: FindTrack;
    accountLinks: AccountLinks;
  }
  interface FastifyRequest {
    /** Set by `authenticateRequest`; read it with `caller(request)`. */
    verifiedUser: VerifiedUser | null;
  }
}
