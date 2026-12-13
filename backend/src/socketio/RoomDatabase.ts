import { QueryData } from "@supabase/supabase-js";
import { adminSupabase } from "../lib/clients";

// Only their types are used: building a query sends nothing.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const queryWithConfig = adminSupabase
  .from("rooms")
  .select("*, room_configurations(*)");
export type RoomWithConfigDatabase = QueryData<typeof queryWithConfig>[0];

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const queryInnerForeignTable = adminSupabase
  .from("rooms")
  .select("*, streaming_services(*), room_configurations(*)");
export type RoomWithForeignTable = QueryData<typeof queryInnerForeignTable>[0];
