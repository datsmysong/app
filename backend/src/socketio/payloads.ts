import type { PlayingJSONTrack } from "commons/backend-types";
import type { Response } from "commons/socket.io-types";

/** Track links and ids. Real ones stay well under this. */
export const MAX_LINK_LENGTH = 2048;
export const MAX_SEARCH_LENGTH = 200;
/** A day: no track a room plays is longer. */
const MAX_POSITION_MS = 24 * 60 * 60 * 1000;
const MAX_TEXT_LENGTH = 1024;
const MAX_GENRES = 20;

export function isLink(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_LINK_LENGTH
  );
}

export function searchText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 && text.length <= MAX_SEARCH_LENGTH ? text : null;
}

/** An index into a list of `length` items. */
export function isIndex(value: unknown, length: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < length;
}

/** Spotify takes whole percents. */
export function volumePercent(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > 100) return null;
  return Math.round(value);
}

/** A position in the playing track, in whole milliseconds. */
export function positionMs(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > MAX_POSITION_MS) return null;
  return Math.floor(value);
}

export function isFunction(
  value: unknown
): value is (...args: unknown[]) => unknown {
  return typeof value === "function";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown) {
  return typeof value === "string" && value.length <= MAX_TEXT_LENGTH ? value : "";
}

/**
 * A secure link, or "". Members' apps load what the host's player sends, so
 * nothing on plain http or another scheme gets through.
 */
function httpsLink(value: unknown) {
  const link = text(value);
  if (!URL.canParse(link)) return "";
  return new URL(link).protocol === "https:" ? link : "";
}

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

const invalidAnswer = {
  data: null,
  error: "The host's player sent an invalid answer",
} as const;

function failure(error: unknown) {
  if (typeof error !== "string") return invalidAnswer;
  return { data: null, error: text(error) || "The host's player failed" };
}

/** The host's player answer to a command: `{ error: null }` or `{ error: "…" }`. */
export function commandAnswer(answer: unknown): Response<void> {
  if (!isRecord(answer)) return invalidAnswer;
  if (answer.error !== null) return failure(answer.error);
  return { data: undefined, error: null };
}

/**
 * The host's player answer to a playback state request. It is broadcast to
 * the whole room, so it is rebuilt from the fields a track has, never passed
 * on as sent. The player only knows part of a track: the rest is filled in.
 */
export function playbackStateAnswer(
  answer: unknown,
  now = Date.now()
): Response<PlayingJSONTrack | null> {
  if (!isRecord(answer)) return invalidAnswer;
  if (answer.error !== null) return failure(answer.error);
  if (answer.data === null || answer.data === undefined) {
    return { data: null, error: null };
  }

  const track = answer.data;
  if (
    !isRecord(track) ||
    !httpsLink(track.url) ||
    !isTime(track.duration) ||
    !isTime(track.currentTime) ||
    typeof track.isPlaying !== "boolean"
  ) {
    return invalidAnswer;
  }
  const url = httpsLink(track.url);
  return {
    data: {
      url,
      id: text(track.id) || url,
      title: text(track.title),
      artistsName: text(track.artistsName),
      albumName: text(track.albumName),
      imgUrl: httpsLink(track.imgUrl),
      genres: Array.isArray(track.genres)
        ? track.genres.filter((genre) => typeof genre === "string" && genre.length <= 100).slice(0, MAX_GENRES)
        : [],
      duration: track.duration,
      currentTime: track.currentTime,
      isPlaying: track.isPlaying,
      updated_at: now,
      addedBy: "",
      votes: [],
    },
    error: null,
  };
}
