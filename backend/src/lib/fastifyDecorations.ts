import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from "commons/socket.io-types";
import type { Server } from "socket.io";
import type { AccountLinks } from "./accountLinks";
import type { GuardedAuthenticator, VerifiedUser } from "./auth-utils";
import type { LiveRooms } from "./liveRooms";
import type { Store } from "./store";
import type { FindTrack } from "./tracks";

// What `buildApp` decorates the server and its requests with.
declare module "fastify" {
  interface FastifyInstance {
    io: Server<ClientToServerEvents, ServerToClientEvents>;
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
