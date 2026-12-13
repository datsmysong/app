import { PlayedJSONTrack } from "./backend-types";
import { StreamingService } from "./database-types-utils";

export type Participant = {
  profile: {
    id: string;
    nickname: string;
    /** Null for a profile with no account. */
    userProfileId: string | null;
  };
};

export type ProcessedRoom = {
  name: string;
  participants: Participant[];
  duration: string;
  playedSongs: PlayedJSONTrack[];
  mostPlayedGenre: string;
  streamingService: StreamingService;
  averageSongDuration: number;
  createdAt: string;
};
