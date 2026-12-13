// Modules that create service clients at import time read these. Nothing in
// the tests reaches them: every route gets fakes.
process.env.SUPABASE_URL = "http://127.0.0.1:9";
process.env.SERVICE_ROLE = "test-service-role";
process.env.SUPABASE_ANON_KEY = "test-anon-key";
process.env.SPOTIFY_CLIENT_ID = "test-spotify-id";
process.env.SPOTIFY_CLIENT_SECRET = "test-spotify-secret";
process.env.SOUNDCLOUD_CLIENT_ID = "test-soundcloud-id";
process.env.SOUNDCLOUD_CLIENT_SECRET = "test-soundcloud-secret";
process.env.BACKEND_URL = "https://api.datsmysong.test";
process.env.FRONTEND_URL = "https://datsmysong.test";
