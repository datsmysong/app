import { getApiUrl } from "./apiUrl";
import { supabase } from "./supabase";

/**
 * Calls the backend as the signed-in user: the backend authenticates every
 * request with the Supabase access token, never with cookies.
 */
export async function apiFetch(path: string, init: RequestInit = {}) {
  const { data } = await supabase.auth.getSession();
  const headers = new Headers(init.headers);
  if (data.session) {
    headers.set("Authorization", `Bearer ${data.session.access_token}`);
  }
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  return fetch(getApiUrl().replace(/\/$/, "") + path, { ...init, headers });
}

/** The message the backend sent with an error response. */
export async function apiErrorMessage(response: Response) {
  const body = await response.json().catch(() => null);
  return typeof body?.error === "string" ? body.error : response.statusText;
}
