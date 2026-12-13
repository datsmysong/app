import type { StreamingService } from "commons/database-types-utils";

/**
 * What the HTTP routes read and write, independent of the database behind it.
 * Methods throw on storage failures; the error handler turns those into a
 * generic 500.
 */
export interface Store {
  profileIdForAccount(accountId: string): Promise<string | null>;

  findRoom(roomId: string): Promise<StoredRoom | null>;
  findRoomMember(
    roomId: string,
    profileId: string
  ): Promise<{ hasLeft: boolean; banned: boolean } | null>;
  createRoom(room: NewRoom): Promise<CreateRoomResult>;
  leaveRoom(roomId: string, profileId: string): Promise<void>;
  /**
   * Closes the room, freeing its code, then saves the played tracks. A room
   * that is closed stays closed, even when its history cannot be saved.
   */
  endRoom(roomId: string, playedTracks: PlayedTrack[]): Promise<EndRoomResult>;
  updateRoomConfiguration(
    configurationId: string,
    configuration: RoomRules
  ): Promise<void>;
  roomSummary(roomId: string): Promise<RoomSummary | null>;

  streamingServices(): Promise<StreamingService[]>;
  boundServiceIds(profileId: string): Promise<string[]>;
  unbindService(profileId: string, serviceId: string): Promise<void>;
  /** Replaces the profile's tokens for the service, if any. */
  bindService(
    profileId: string,
    serviceId: string,
    tokens: ServiceTokens
  ): Promise<void>;
  recentTracks(profileId: string, limit: number): Promise<RecentTrack[]>;

  isUsernameTaken(username: string): Promise<boolean>;
  /** Gives an account its profile. */
  createProfile(profile: NewProfile): Promise<CreateProfileResult>;
}

export type ServiceTokens = {
  accessToken: string;
  refreshToken: string;
  /** ISO timestamp. */
  expiresAt: string;
};

export type NewProfile = {
  accountId: string;
  nickname: string;
  /** Null until the person picks one, for accounts made through a provider. */
  username: string | null;
};

export type CreateProfileResult =
  | { outcome: "created"; profileId: string }
  | { outcome: "username-taken" };

export type StoredRoom = {
  id: string;
  hostProfileId: string | null;
  isActive: boolean;
  configurationId: string | null;
};

export type RoomRules = {
  voteSkipping: boolean;
  voteSkippingPercentage: number;
  maxMusicPerUser: number;
  maxMusicDuration: number;
};

export type NewRoom = RoomRules & {
  name: string;
  code: string;
  serviceId: string;
  hostProfileId: string;
};

export type CreateRoomResult =
  | { outcome: "created"; roomId: string }
  | { outcome: "code-taken" }
  | { outcome: "unknown-service" };

export type EndRoomResult =
  | { outcome: "ended" }
  | { outcome: "ended-without-history"; error: Error }
  | { outcome: "already-ended" };

/** A track as the room history stores it: by URL, with who added it. */
export type PlayedTrack = { url: string; addedBy: string };

export type RoomSummary = {
  name: string;
  createdAt: string;
  endedAt: string | null;
  streamingService: StreamingService | null;
  participants: {
    profileId: string;
    nickname: string;
    userProfileId: string | null;
  }[];
  /** In play order. */
  playedTracks: { url: string; addedBy: string | null }[];
};

export type RecentTrack = { url: string; serviceId: string };
