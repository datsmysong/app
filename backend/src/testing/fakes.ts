import "./env";
import type { StreamingService } from "commons/database-types-utils";
import { buildApp, type AppDependencies } from "../app";
import type { AccountLinks } from "../lib/accountLinks";
import type { LiveRooms } from "../lib/liveRooms";
import { createAuthenticator, type Authenticator } from "../lib/auth-utils";
import type {
  NewProfile,
  RoomRules,
  RoomSummary,
  ServiceTokens,
  Store,
} from "../lib/store";
import type { FindTrack } from "../lib/tracks";

export const ids = {
  alice: "00000000-0000-4000-8000-00000000a11c",
  bob: "00000000-0000-4000-8000-000000000b0b",
  mallory: "00000000-0000-4000-8000-00000000004d",
  room: "00000000-0000-4000-8000-0000000000aa",
  configuration: "00000000-0000-4000-8000-0000000000cc",
  spotify: "a2d17b25-d87e-42af-9e79-fd4df6b59222",
};

/** Bearer token → profile id. Alice hosts the room, Bob is in it, Mallory is not. */
export const tokens = {
  alice: "token-alice",
  bob: "token-bob",
  mallory: "token-mallory",
};

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

export function fakeStore() {
  const room = {
    id: ids.room,
    hostProfileId: ids.alice as string | null,
    isActive: true,
    configurationId: ids.configuration as string | null,
  };
  const members = new Map([[ids.bob, { hasLeft: false, banned: false }]]);
  const calls = {
    endRoom: [] as Parameters<Store["endRoom"]>[],
    leaveRoom: [] as Parameters<Store["leaveRoom"]>[],
    updateRoomConfiguration: [] as [string, RoomRules][],
    createProfile: [] as NewProfile[],
  };
  /** Bound services, keyed `profileId serviceId`. */
  const bindings = new Map<string, ServiceTokens>();
  const usernames = new Set(["alice", "bob"]);
  /** Account id → profile id, for accounts that have a profile. */
  const profiles = new Map<string, string>();
  const summary: RoomSummary = {
    name: "Soirée",
    createdAt: "2026-12-01T20:00:00Z",
    endedAt: "2026-12-01T22:00:00Z",
    streamingService: {
      service_id: ids.spotify,
      service_name: "Spotify",
    } as StreamingService,
    participants: [
      { profileId: ids.alice, nickname: "Alice", userProfileId: ids.alice },
      { profileId: ids.bob, nickname: "Bob", userProfileId: ids.bob },
    ],
    playedTracks: [
      { url: "https://open.spotify.com/track/first", addedBy: ids.bob },
    ],
  };

  const store: Store = {
    async profileIdForAccount(accountId) {
      return profiles.get(accountId) ?? null;
    },
    // Like Postgres, which compares uuids whatever their case.
    async findRoom(roomId) {
      return roomId.toLowerCase() === room.id ? { ...room } : null;
    },
    async findRoomMember(roomId, profileId) {
      return roomId.toLowerCase() === room.id
        ? (members.get(profileId) ?? null)
        : null;
    },
    async createRoom() {
      return { outcome: "created", roomId: ids.room };
    },
    async leaveRoom(...args) {
      calls.leaveRoom.push(args);
    },
    async endRoom(...args) {
      calls.endRoom.push(args);
      if (!room.isActive) return { outcome: "already-ended" };
      room.isActive = false;
      return { outcome: "ended" };
    },
    async updateRoomConfiguration(...args) {
      calls.updateRoomConfiguration.push(args);
    },
    async roomSummary(roomId) {
      return roomId === room.id ? summary : null;
    },
    async streamingServices() {
      return [];
    },
    async boundServiceIds() {
      return [ids.spotify];
    },
    async unbindService() {},
    async bindService(profileId, serviceId, tokens) {
      bindings.set(`${profileId} ${serviceId}`, tokens);
    },
    async isUsernameTaken(username) {
      return usernames.has(username);
    },
    async createProfile(profile) {
      calls.createProfile.push(profile);
      if (profile.username !== null && usernames.has(profile.username)) {
        return { outcome: "username-taken" };
      }
      if (profile.username !== null) usernames.add(profile.username);
      const profileId = `profile-of-${profile.accountId}`;
      profiles.set(profile.accountId, profileId);
      return { outcome: "created", profileId };
    },
    async recentTracks() {
      return [];
    },
  };
  return { store, room, members, calls, bindings, usernames, profiles };
}

type FakeLiveRooms = LiveRooms & { closed: string[]; historyRead: string[] };

/** Live rooms are keyed by the exact, lowercase room id. */
export function fakeLiveRooms(): FakeLiveRooms {
  const closed: string[] = [];
  const historyRead: string[] = [];
  return {
    closed,
    historyRead,
    snapshot: (roomId) =>
      roomId === ids.room
        ? {
          currentActiveRoom: roomId,
          queue: [],
          currentlyPlaying: null,
          voteSkipActualTrack: [],
        }
        : null,
    playedTracks: (roomId) => {
      historyRead.push(roomId);
      return [];
    },
    close: (roomId) => closed.push(roomId),
    open: async () => ({ data: null, error: "Room not found" }),
    getRoom: () => null,
  };
}

const accountForToken: Record<string, string> = {
  [tokens.alice]: "alice",
  [tokens.bob]: "bob",
  [tokens.mallory]: "mallory",
};
const profileForAccount: Record<string, string> = {
  alice: ids.alice,
  bob: ids.bob,
  mallory: ids.mallory,
};

/**
 * The real authenticator, over a fake auth provider that knows three tokens,
 * minus the ones revoked since.
 */
export const fakeAuthenticator = (revoked: ReadonlySet<string> = new Set()) =>
  createAuthenticator({
    accountIdForToken: async (token) =>
      revoked.has(token) ? null : (accountForToken[token] ?? null),
    profileIdForAccount: async (accountId) =>
      profileForAccount[accountId] ?? null,
  });

export function testApp(
  overrides: {
    authenticate?: Authenticator;
    findTrack?: FindTrack;
    store?: Store;
    liveRooms?: LiveRooms;
    socketConnectionAgeMs?: () => number;
    accountLinks?: AccountLinks;
    logger?: AppDependencies["logger"];
  } = {}
) {
  const fakes = fakeStore();
  const liveRooms = fakeLiveRooms();
  const app = buildApp({
    authenticate: overrides.authenticate ?? fakeAuthenticator(),
    store: overrides.store ?? fakes.store,
    liveRooms: overrides.liveRooms ?? liveRooms,
    findTrack:
      overrides.findTrack ??
      (async (_serviceId, url) => ({
        id: url,
        url,
        title: "Track",
        duration: 180000,
        artistsName: "Artist",
        albumName: "Album",
        imgUrl: "https://example.com/cover.jpg",
        genres: ["pop"],
      })),
    corsOrigins: ["https://datsmysong.app"],
    cookieSecret: "test-cookie-secret",
    socketConnectionAgeMs: overrides.socketConnectionAgeMs,
    accountLinks: overrides.accountLinks,
    logger: overrides.logger,
  });
  return { app, ...fakes, liveRooms };
}
