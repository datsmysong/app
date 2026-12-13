import * as Sentry from "@sentry/node";
import { RoomJSON } from "commons/backend-types";
import { config } from "dotenv";
import { withoutRequestQuery } from "./lib/loggableUrl";

config({ path: ".env.local", quiet: true });

/**
 * If we set the CORS origin to ["*"], it tells the client that all origins are accepted
 * This won't work if the client fetches our backend with credentials, because it's simply unauthorized by the CORS spec
 * To fix this, we return [true], which sets the CORS origin header to the request origin, which means it will trick the client to believe only its origin is allowed to fetch the URL

 * Returns an array of allowed CORS origins based on the current environment.
 * @param devValue - The value to use when inside a development environment.
 * @returns An array of allowed CORS origins.
 */
const corsOrigin: (devValue?: string | boolean) => (string | boolean)[] = (
  devValue = true
) => {
  if (process.env.NODE_ENV === "development") return [devValue];
  return ["https://datsmysong.app", "https://api.datsmysong.app/"];
};

// Ensure to call this before requiring any other modules!
Sentry.init({
  dsn: "https://349dd8dd31222fcee73479d237a589dd@o4507124937064448.ingest.de.sentry.io/4507226372636752",

  // Add Performance Monitoring by setting tracesSampleRate
  // We recommend adjusting this value in production
  tracesSampleRate: 1.0,
  environment: process.env.NODE_ENV,
  enabled: process.env.NODE_ENV === "production",
  debug: process.env.NODE_ENV === "development",
  // Before v11 the SDK attached no stack trace to captured messages.
  attachStacktrace: false,
  // v11 collects cookies, request bodies and user IPs unless told otherwise.
  // Session cookies and request bodies must not leave the server, so this
  // keeps the restrictive baseline the v11 migration guide documents.
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: {
      request: { deny: ["forwarded", "-ip", "remote-", "via", "-user"] },
      response: { deny: ["forwarded", "-ip", "remote-", "via", "-user"] },
    },
    httpBodies: [],
    // Sign-in callbacks receive codes, states, link ids and return addresses.
    urlQueryParams: false,
    genAI: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    graphQL: { document: false, variables: false },
  },
  beforeSend: withoutRequestQuery,
  beforeSendTransaction: withoutRequestQuery,
  // The Fastify integration puts the query string in `url.path`, which
  // urlQueryParams does not filter.
  beforeSendSpan: (span) => {
    const path = span.attributes["url.path"];
    if (typeof path === "string") {
      span.attributes["url.path"] = path.split("?")[0];
    }
    return span;
  },
});

// (!) These imports must come after the Sentry.init call
import { buildApp } from "./app";
import Room from "./socketio/Room";
import onRoomWSConnection from "./socketio/RoomIO";
import RoomStorage, { getMusicPlatform } from "./RoomStorage";
import {
  createAuthenticator,
  supabaseAccountIdForToken,
} from "./lib/auth-utils";
import { adminSupabase } from "./lib/clients";
import { supabaseStore } from "./lib/supabaseStore";
import { findTrackOn } from "./lib/tracks";

if (!process.env.FRONTEND_URL) {
  throw new Error(
    "Missing FRONTEND_URL environment variable, check .env.local.example file"
  );
}

if (
  !process.env.SOUNDCLOUD_CLIENT_ID ||
  !process.env.SOUNDCLOUD_CLIENT_SECRET
) {
  throw new Error(
    "Missing SOUNDCLOUD_CLIENT_ID or SOUNDCLOUD_CLIENT_SECRET environment variable"
  );
}

// Sign-in and account links send providers back to it, in every environment.
if (!process.env.BACKEND_URL) {
  throw new Error(
    "Missing BACKEND_URL environment variable, check .env.local.example file"
  );
}

// Signs cookies. Only local development may fall back to a fixed, public value.
const cookieSecret =
  process.env.FASTIFY_COOKIE_SECRET ||
  (process.env.NODE_ENV === "development"
    ? "datsmysong-dev-cookie-secret"
    : "");

if (!cookieSecret) {
  throw new Error(
    "Missing FASTIFY_COOKIE_SECRET environment variable, check .env.local.example file"
  );
}

const store = supabaseStore(adminSupabase);

export const server = buildApp({
  authenticate: createAuthenticator({
    accountIdForToken: supabaseAccountIdForToken(adminSupabase),
    profileIdForAccount: store.profileIdForAccount,
  }),
  store,
  liveRooms: {
    snapshot(roomId) {
      const room = RoomStorage.getRoomStorage().getRoom(roomId);
      return room ? (Room.toJSON(room) as RoomJSON) : null;
    },
    playedTracks(roomId) {
      const room = RoomStorage.getRoomStorage().getRoom(roomId);
      return (room?.getHistory() ?? []).map(({ url, addedBy }) => ({
        url,
        addedBy,
      }));
    },
    close(roomId) {
      RoomStorage.getRoomStorage().removeRoomByUuid(roomId);
    },
  },
  findTrack: findTrackOn(getMusicPlatform),
  corsOrigins: corsOrigin(),
  cookieSecret,
  logger: {
    transport: {
      target: "pino-pretty",
    },
  },
});

server.ready().then(() => {
  server.io.of(/^\/room\/.*$/i).on("connection", onRoomWSConnection);
});

server.listen({ port: Number(process.env.PORT) || 3000, host: "0.0.0.0" });
