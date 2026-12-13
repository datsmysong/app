// https://developer.spotify.com/documentation/web-api/concepts/scopes
// Only what the backend's SpotifyRemote calls need, plus the email that
// Supabase sign-in reads. Search and track lookups use client credentials.
const scopes = [
  "user-read-playback-state",
  "user-modify-playback-state",
  "user-read-currently-playing",
  "user-read-email",
];

export const getSpotifyScopes = () => {
  return scopes.join(" ");
};
