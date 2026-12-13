import { PlayedJSONTrack } from "commons/backend-types";
import { Participant, ProcessedRoom } from "commons/room-types";
import { FastifyReply, FastifyRequest } from "fastify";
import { caller } from "../lib/auth-utils";
import { ForbiddenError, NotFoundError } from "../lib/errors";
import { roleInRoom } from "../lib/roomRole";
import type { RoomSummary } from "../lib/store";
import type { FindTrack } from "../lib/tracks";

/** The summary of a room, for the screen shown once it has ended. */
export default async function RoomGET(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply
) {
  const { id: roomId } = request.params;
  const { store, findTrack } = request.server;

  const { role } = await roleInRoom(store, roomId, caller(request).profileId);
  if (role === "banned" || role === "stranger")
    throw new ForbiddenError("You are not in this room");

  const summary = await store.roomSummary(roomId);
  if (!summary?.streamingService) throw new NotFoundError("Room not found");

  return reply.send(await processRoom(summary, findTrack));
}

async function processRoom(
  summary: RoomSummary,
  findTrack: FindTrack
): Promise<ProcessedRoom> {
  const streamingService = summary.streamingService!;
  const createdAt = new Date(summary.createdAt);
  const endedAt = new Date(summary.endedAt ?? Date.now());

  const playedSongs = await playedTracks(
    summary,
    streamingService.service_id,
    findTrack
  );

  const averageSongDuration =
    playedSongs.length === 0
      ? 0
      : playedSongs.reduce((total, song) => total + song.duration, 0) /
        playedSongs.length;

  return {
    name: summary.name,
    createdAt: createdAt.toLocaleDateString("fr-FR", {
      year: "numeric",
      month: "short",
      day: "numeric",
    }),
    duration: Intl.DateTimeFormat("fr-FR", {
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    }).format(endedAt.getTime() - createdAt.getTime()),
    streamingService,
    playedSongs,
    averageSongDuration,
    mostPlayedGenre: mostPlayedGenre(playedSongs),
    participants: summary.participants.map(
      (participant): Participant => ({
        profile: {
          id: participant.profileId,
          nickname: participant.nickname,
          userProfileId: participant.userProfileId,
        },
      })
    ),
  };
}

async function playedTracks(
  summary: RoomSummary,
  serviceId: string,
  findTrack: FindTrack
): Promise<PlayedJSONTrack[]> {
  const tracks = await Promise.all(
    summary.playedTracks.map(async (played, index) => {
      if (!played.addedBy) return null;
      const track = await findTrack(serviceId, played.url);
      if (!track) return null;
      return {
        ...track,
        position: index + 1,
        addedBy: played.addedBy,
        votes: [],
      };
    })
  );
  return tracks.filter((track) => track !== null);
}

function mostPlayedGenre(songs: PlayedJSONTrack[]) {
  const playCounts = new Map<string, number>();
  for (const genre of songs.flatMap((song) => song.genres)) {
    playCounts.set(genre, (playCounts.get(genre) ?? 0) + 1);
  }

  let mostPlayed = { genre: "Aucune musique", count: 0 };
  for (const [genre, count] of playCounts) {
    if (count > mostPlayed.count) mostPlayed = { genre, count };
  }
  return mostPlayed.genre;
}
