import { JSONTrack } from "commons/backend-types";
import type MusicPlatform from "../musicplatform/MusicPlatform";
import TrackMetadata from "../musicplatform/TrackMetadata";

/** Looks up a track by the URL the room history stores. */
export type FindTrack = (
  serviceId: string,
  trackUrl: string
) => Promise<JSONTrack | null>;

/** Platforms look tracks up by id, so the id is read from the stored URL first. */
export async function trackFromUrl(
  platform: MusicPlatform,
  trackUrl: string
): Promise<JSONTrack | null> {
  if (!URL.canParse(trackUrl)) return null;

  const track = TrackMetadata.createFromURL(platform, new URL(trackUrl));
  return track ? await track.toJSON() : null;
}

export function findTrackOn(
  platformFor: (serviceId: string) => MusicPlatform | null
): FindTrack {
  return async (serviceId, trackUrl) => {
    const platform = platformFor(serviceId);
    return platform ? trackFromUrl(platform, trackUrl) : null;
  };
}
