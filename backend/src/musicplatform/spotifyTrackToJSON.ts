import type { Artist, Image, Track } from "@spotify/web-api-ts-sdk";
import type { JSONTrack } from "commons/backend-types";

const SMALLEST_USABLE_ARTWORK_WIDTH = 46;

/**
 * Spotify can answer a track lookup with an object that is not a full track
 * (a removed track, a local file, an episode), so every field is checked
 * before use. Returns null when the object cannot be shown as a track.
 */
export default function spotifyTrackToJSON(
  data: Track | null | undefined
): JSONTrack | null {
  if (data?.album == null || !Array.isArray(data.artists)) return null;

  try {
    const url = new URL(data.external_urls.spotify).toString();
    const artwork = pickArtwork(data.album.images ?? []);
    // A track without artwork is still shown, with an empty image
    const imgUrl = artwork?.url ? new URL(artwork.url).toString() : "";
    const genres = (data.artists.at(0) as Artist | undefined)?.genres;

    return {
      url,
      title: data.name,
      duration: data.duration_ms,
      artistsName: data.artists.map((artist) => artist.name).join(", "),
      albumName: data.album.name,
      imgUrl,
      genres: genres ?? [],
      id: data.uri,
    };
  } catch {
    return null;
  }
}

function pickArtwork(images: Image[]): Image | undefined {
  const usable = images.filter(
    (image) => image.width >= SMALLEST_USABLE_ARTWORK_WIDTH
  );
  if (usable.length === 0) return images.at(0);

  return usable.reduce((acc, current) =>
    current.width < acc.width ? current : acc
  );
}
