/**
 * The API's public address, from configuration only. OAuth providers compare
 * the `redirect_uri` of the token request with the one they were sent to, so
 * it must never follow the request's `Host` or `X-Forwarded-Host`.
 */
export function backendUrl(): string {
  const configured = process.env.BACKEND_URL;
  if (!configured) throw new Error("Missing BACKEND_URL");
  return configured.replace(/\/+$/, "");
}
