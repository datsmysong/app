import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "commons/database-types";
import type { RoomRules } from "../lib/store";

/**
 * What live rooms read from the database. Rules are read when they apply, so
 * the host's changes take effect without reopening the room.
 */
export interface RoomCatalog {
  /** An active room's streaming service and rules; null once it has ended. */
  liveRoom(roomId: string): Promise<{ serviceId: string; rules: RoomRules } | null>;
  /** People in the room now, the host included: neither gone nor banned. */
  memberCount(roomId: string): Promise<number>;
}

/** Reads with the service role: callers check access first. Throws on storage failures. */
export function supabaseRoomCatalog(db: SupabaseClient<Database>): RoomCatalog {
  return {
    async liveRoom(roomId) {
      const { data, error } = await db
        .from("rooms")
        .select("service_id, room_configurations(*)")
        .eq("id", roomId)
        .eq("is_active", true)
        .maybeSingle();
      if (error) throw new Error(`Reading the live room failed: ${error.message}`);
      const configuration = Array.isArray(data?.room_configurations)
        ? data.room_configurations[0]
        : data?.room_configurations;
      if (!data?.service_id || !configuration) return null;
      return {
        serviceId: data.service_id,
        rules: {
          voteSkipping: configuration.vote_skipping,
          voteSkippingPercentage: configuration.vote_skipping_needed_percentage,
          maxMusicPerUser: configuration.max_music_count_in_queue_per_participant,
          maxMusicDuration: configuration.max_music_duration,
        },
      };
    },

    async memberCount(roomId) {
      const { count, error } = await db
        .from("room_users")
        .select("profile_id", { count: "exact", head: true })
        .eq("room_id", roomId)
        .eq("has_left", false)
        .eq("banned", false);
      if (error) throw new Error(`Counting the room members failed: ${error.message}`);
      return count ?? 0;
    },
  };
}
