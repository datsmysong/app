// https://developer.spotify.com/documentation/web-api/concepts/scopes
// Playback is what the backend's SpotifyRemote calls today; playlists and
// liked tracks are asked for now so the features planned on them need no new
// consent. The email is what Supabase sign-in reads. Search and track lookups
// use client credentials.
const scopes = [
  "user-read-playback-state",
  "user-modify-playback-state",
  "user-read-currently-playing",
  "playlist-read-private",
  "playlist-read-collaborative",
  "playlist-modify-private",
  "playlist-modify-public",
  "user-library-read",
  "user-library-modify",
  "user-read-email",
];

export const getSpotifyScopes = () => {
  return scopes.join(" ");
};
