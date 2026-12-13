import { FastifyReply, FastifyRequest } from "fastify";
import { BadRequestError } from "../lib/errors";
import { serviceIds } from "../lib/linkProviders";
import { redirectCarryingSecret } from "../lib/security";
import {
  appDestination,
  declinedOrFailed,
  returnUnfinished,
  type Unfinished,
} from "../lib/signInDestinations";
import createClient from "../lib/supabase";
import {
  clearAuthCookies,
  signInProvider,
  verifierCookieName,
  verifierOnlyCookieMethods,
} from "../lib/supabaseCookies";

export const signInCallbackSchema = {
  querystring: {
    type: "object",
    required: ["redirect_url"],
    properties: {
      redirect_url: { type: "string", maxLength: 2048 },
      code: { type: "string", maxLength: 512 },
      // Set by Supabase when the provider or the person refused.
      error: { type: "string", maxLength: 256 },
    },
  },
} as const;

type Query = { redirect_url: string; code?: string; error?: string };

/**
 * Supabase sends the browser here with a sign-in code. The code is traded for
 * a session with the verifier `/auth/redirection` kept, and the session goes
 * back to the app in the URL fragment, to the app's own addresses only. A
 * sign-in that cannot finish goes back there too, saying why.
 */
export default async function AuthCallbackGET(
  request: FastifyRequest,
  reply: FastifyReply
) {
  const { redirect_url, code, error } = request.query as Query;
  const destination = appDestination(redirect_url);
  if (!destination) {
    throw new BadRequestError("This sign-in does not lead back to the app");
  }
  const unfinished = (reason: Unfinished) =>
    returnUnfinished(reply, destination.url, "sign_in_error", reason);

  const hasVerifier = request.cookies[verifierCookieName()] !== undefined;
  const provider = signInProvider(request);
  const supabase = createClient(verifierOnlyCookieMethods(request.cookies));
  clearAuthCookies(request, reply);
  if (!code) return unfinished(declinedOrFailed(error));
  if (!hasVerifier) return unfinished("expired");

  const exchange = await supabase.auth.exchangeCodeForSession(code);
  if (!exchange.data.session) {
    const status = exchange.error?.status;
    request.log.warn(
      { reason: exchange.error?.code, status },
      "Supabase refused the sign-in code"
    );
    // A used or outdated code is a 4xx; anything else is on Supabase's side.
    return unfinished(status && status < 500 ? "expired" : "failed");
  }
  const { session, user } = exchange.data;
  const store = request.server.store;

  let profileId = await store.profileIdForAccount(user.id);
  if (!profileId) {
    const created = await store.createProfile({
      accountId: user.id,
      nickname: user.user_metadata.full_name,
      username: null,
    });
    // Without a username, no other profile can be in the way.
    if (created.outcome !== "created") throw new Error("Profile not created");
    profileId = created.profileId;
  }

  // The provider tokens belong to the provider this sign-in went through,
  // whichever one the account was created with. Without them, the person is
  // still signed in, and can link Spotify from the app.
  const { provider_token, provider_refresh_token } = session;
  if (provider === "spotify" && provider_token && provider_refresh_token) {
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 1);
    await store.bindService(profileId, serviceIds.spotify, {
      accessToken: provider_token,
      refreshToken: provider_refresh_token,
      expiresAt: expiresAt.toISOString(),
    });
  } else if (provider === "spotify") {
    request.log.warn("Spotify signed the person in without sharing access");
  }

  const returnTo = new URL(destination.url);
  returnTo.hash = "";
  return redirectCarryingSecret(
    reply,
    returnTo.href +
      "#tokens=" +
      encodeURIComponent(session.refresh_token) +
      ";" +
      encodeURIComponent(session.access_token)
  );
}
