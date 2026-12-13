import type {
  PostgrestError,
  PostgrestSingleResponse,
  SupabaseClient,
} from "@supabase/supabase-js";
import type { Database } from "commons/database-types";
import type { PlayedTrack, Store } from "./store";

const UNIQUE_VIOLATION = "23505";

/** Keeps PostgREST's details for the logs: only the error handler talks to clients. */
class StorageError extends Error {
  constructor(operation: string, cause: PostgrestError) {
    super(`${operation} failed: ${cause.message}`, { cause });
    this.name = "StorageError";
  }
}

function orThrow<T>(operation: string, result: PostgrestSingleResponse<T>): T {
  if (result.error) throw new StorageError(operation, result.error);
  return result.data;
}

/** PostgREST embeds a to-one relation as an object, but older types say array. */
function one<T>(embedded: T | T[] | null): T | null {
  return Array.isArray(embedded) ? (embedded[0] ?? null) : embedded;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reads and writes with the service role, so every route must check access first. */
export function supabaseStore(db: SupabaseClient<Database>): Store {
  /**
   * Live rooms record who added each track as the client said it. A track
   * added by an id that is no profile is kept, by nobody, so that one bad id
   * cannot keep the whole history from being saved.
   */
  async function existingProfileIds(ids: string[]) {
    if (ids.length === 0) return new Set<string>();
    const profiles = orThrow(
      "Reading who added the played tracks",
      await db.from("profile").select("id").in("id", ids)
    );
    return new Set(profiles.map((profile) => profile.id));
  }

  async function saveHistory(roomId: string, playedTracks: PlayedTrack[]) {
    const claimedIds = [
      ...new Set(playedTracks.map((track) => track.addedBy)),
    ].filter((id) => UUID.test(id));
    const profileIds = await existingProfileIds(claimedIds);

    orThrow(
      "Saving the room history",
      await db.from("room_history").insert(
        playedTracks.map((track, index) => ({
          room_id: roomId,
          music_id: track.url,
          profile_id: profileIds.has(track.addedBy) ? track.addedBy : null,
          position: index + 1,
        }))
      )
    );
  }

  async function isUsernameTaken(username: string) {
    const rows = orThrow(
      "Looking up the username",
      await db
        .from("user_profile")
        .select("username")
        .eq("username", username)
        .limit(1)
    );
    return rows.length > 0;
  }

  return {
    async profileIdForAccount(accountId) {
      const row = orThrow(
        "Reading the user profile",
        await db
          .from("user_profile")
          .select("user_profile_id")
          .eq("account_id", accountId)
          .maybeSingle()
      );
      return row?.user_profile_id ?? null;
    },

    async findRoom(roomId) {
      const row = orThrow(
        "Reading the room",
        await db
          .from("rooms")
          .select("id, host_user_profile_id, is_active, configuration_id")
          .eq("id", roomId)
          .maybeSingle()
      );
      if (!row) return null;
      return {
        id: row.id,
        hostProfileId: row.host_user_profile_id,
        isActive: row.is_active,
        configurationId: row.configuration_id,
      };
    },

    async findRoomMember(roomId, profileId) {
      const row = orThrow(
        "Reading the room member",
        await db
          .from("room_users")
          .select("has_left, banned")
          .eq("room_id", roomId)
          .eq("profile_id", profileId)
          .maybeSingle()
      );
      return row ? { hasLeft: row.has_left, banned: row.banned } : null;
    },

    async createRoom(room) {
      const service = orThrow(
        "Reading the streaming service",
        await db
          .from("streaming_services")
          .select("service_id")
          .eq("service_id", room.serviceId)
          .maybeSingle()
      );
      if (!service) return { outcome: "unknown-service" };

      const configuration = orThrow(
        "Creating the room settings",
        await db
          .from("room_configurations")
          .insert({
            vote_skipping: room.voteSkipping,
            vote_skipping_needed_percentage: room.voteSkippingPercentage,
            max_music_count_in_queue_per_participant: room.maxMusicPerUser,
            max_music_duration: room.maxMusicDuration,
          })
          .select("id")
          .single()
      );

      const discardConfiguration = () =>
        db.from("room_configurations").delete().eq("id", configuration.id);

      const created = await db
        .from("rooms")
        .insert({
          name: room.name,
          code: room.code,
          configuration_id: configuration.id,
          host_user_profile_id: room.hostProfileId,
          service_id: room.serviceId,
        })
        .select("id")
        .single();
      if (created.error) {
        await discardConfiguration();
        if (created.error.code === UNIQUE_VIOLATION) {
          return { outcome: "code-taken" };
        }
        throw new StorageError("Creating the room", created.error);
      }
      const roomId = created.data.id;

      // PostgREST has no transactions: undo the room so its code stays free.
      const host = await db
        .from("room_users")
        .insert({ room_id: roomId, profile_id: room.hostProfileId });
      if (host.error) {
        const undone = await db.from("rooms").delete().eq("id", roomId);
        if (undone.error) {
          // The room still points at its settings: keep them, but free the code.
          await db
            .from("rooms")
            .update({
              code: null,
              is_active: false,
              ended_at: new Date().toISOString(),
            })
            .eq("id", roomId);
        } else {
          await discardConfiguration();
        }
        throw new StorageError("Adding the host to the room", host.error);
      }
      return { outcome: "created", roomId };
    },

    async leaveRoom(roomId, profileId) {
      orThrow(
        "Leaving the room",
        await db
          .from("room_users")
          .update({ has_left: true })
          .eq("room_id", roomId)
          .eq("profile_id", profileId)
      );
    },

    async endRoom(roomId, playedTracks) {
      // Claiming the room first makes a concurrent end, or a retry, a no-op.
      const claimed = orThrow(
        "Ending the room",
        await db
          .from("rooms")
          .update({
            code: null,
            is_active: false,
            ended_at: new Date().toISOString(),
          })
          .eq("id", roomId)
          .eq("is_active", true)
          .select("id")
      );
      if (claimed.length === 0) return { outcome: "already-ended" };

      if (playedTracks.length === 0) return { outcome: "ended" };
      try {
        await saveHistory(roomId, playedTracks);
        return { outcome: "ended" };
      } catch (error) {
        return {
          outcome: "ended-without-history",
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }
    },

    async updateRoomConfiguration(configurationId, rules) {
      orThrow(
        "Updating the room settings",
        await db
          .from("room_configurations")
          .update({
            vote_skipping: rules.voteSkipping,
            vote_skipping_needed_percentage: rules.voteSkippingPercentage,
            max_music_count_in_queue_per_participant: rules.maxMusicPerUser,
            max_music_duration: rules.maxMusicDuration,
          })
          .eq("id", configurationId)
      );
    },

    async roomSummary(roomId) {
      const room = orThrow(
        "Reading the room summary",
        await db
          .from("rooms")
          .select(
            "name, created_at, ended_at, streaming_services(*), room_users(profile(id, nickname, user_profile(user_profile_id))), room_history(music_id, profile_id, position)"
          )
          .eq("id", roomId)
          .order("position", { referencedTable: "room_history" })
          .maybeSingle()
      );
      if (!room) return null;

      return {
        name: room.name,
        createdAt: room.created_at,
        endedAt: room.ended_at,
        streamingService: one(room.streaming_services),
        participants: room.room_users.flatMap(({ profile }) => {
          const member = one(profile);
          if (!member) return [];
          return [
            {
              profileId: member.id,
              nickname: member.nickname,
              userProfileId: one(member.user_profile)?.user_profile_id ?? null,
            },
          ];
        }),
        playedTracks: room.room_history.map((played) => ({
          url: played.music_id,
          addedBy: played.profile_id,
        })),
      };
    },

    async streamingServices() {
      return orThrow(
        "Reading the streaming services",
        await db.from("streaming_services").select("*")
      );
    },

    async boundServiceIds(profileId) {
      const rows = orThrow(
        "Reading the bound services",
        await db
          .from("bound_services")
          .select("service_id")
          .eq("user_profile_id", profileId)
      );
      return rows.map((row) => row.service_id);
    },

    async bindService(profileId, serviceId, tokens) {
      orThrow(
        "Binding the service",
        await db.from("bound_services").upsert({
          user_profile_id: profileId,
          service_id: serviceId,
          access_token: tokens.accessToken,
          refresh_token: tokens.refreshToken,
          expires_in: tokens.expiresAt,
        })
      );
    },

    isUsernameTaken,

    async createProfile({ accountId, nickname, username }) {
      const profile = orThrow(
        "Creating the profile",
        await db.from("profile").insert({ nickname }).select("id").single()
      );
      const linked = await db.from("user_profile").insert({
        account_id: accountId,
        user_profile_id: profile.id,
        username,
      });
      if (!linked.error) return { outcome: "created", profileId: profile.id };

      // Leaves no profile that no account can reach.
      await db.from("profile").delete().eq("id", profile.id);
      if (
        linked.error.code === UNIQUE_VIOLATION &&
        username !== null &&
        (await isUsernameTaken(username))
      ) {
        return { outcome: "username-taken" };
      }
      throw new StorageError("Creating the user profile", linked.error);
    },

    async unbindService(profileId, serviceId) {
      orThrow(
        "Unbinding the service",
        await db
          .from("bound_services")
          .delete()
          .eq("user_profile_id", profileId)
          .eq("service_id", serviceId)
      );
    },

    async recentTracks(profileId, limit) {
      const rows = orThrow(
        "Reading the recent tracks",
        await db
          .from("room_history")
          .select("music_id, rooms(service_id)")
          .eq("profile_id", profileId)
          .order("added_at", { ascending: false })
          .limit(limit)
      );
      return rows.flatMap((row) => {
        const serviceId = one(row.rooms)?.service_id;
        return serviceId ? [{ url: row.music_id, serviceId }] : [];
      });
    },
  };
}
