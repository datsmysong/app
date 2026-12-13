// Modules that create service clients at import time read these. Nothing in
// the tests reaches them: every route gets fakes.
process.env.SUPABASE_URL = "http://127.0.0.1:9";
process.env.SERVICE_ROLE = "test-service-role";
process.env.SUPABASE_ANON_KEY = "test-anon-key";
process.env.SPOTIFY_CLIENT_ID = "test-spotify-id";
process.env.SPOTIFY_CLIENT_SECRET = "test-spotify-secret";
