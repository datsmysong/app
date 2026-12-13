import { FastifyReply, FastifyRequest } from "fastify";
import { caller } from "../lib/auth-utils";

const RECENT_TRACKS_SHOWN = 5;

/** The last tracks the caller added to a room. */
export default async function RecentMusicsGET(
  request: FastifyRequest,
  reply: FastifyReply
) {
  const { store, findTrack } = request.server;
  const recent = await store.recentTracks(
    caller(request).profileId,
    RECENT_TRACKS_SHOWN
  );

  const tracks = await Promise.all(
    recent.map((track) => findTrack(track.serviceId, track.url))
  );
  return reply.send(tracks.filter((track) => track !== null));
}
