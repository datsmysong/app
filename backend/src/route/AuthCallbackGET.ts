import { FastifyReply, FastifyRequest } from "fastify";
import { BadRequestError } from "../lib/errors";
import { serviceIds } from "../lib/linkProviders";
import { redirectCarryingSecret } from "../lib/security";
import { appDestination } from "../lib/signInDestinations";
import createClient from "../lib/supabase";
import {
  clearAuthCookies,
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
    },
  },
} as const;

type Query = { redirect_url: string; code?: string };

/**
 * Supabase sends the browser here with a sign-in code. The code is traded for
 * a session with the verifier `/auth/redirection` kept, and the session goes
 * back to the app in the URL fragment, to the app's own addresses only.
 */
export default async function AuthCallbackGET(
  request: FastifyRequest,
  reply: FastifyReply
) {
  const { redirect_url, code } = request.query as Query;
  const destination = appDestination(redirect_url);
  if (!destination) {
    throw new BadRequestError("This sign-in does not lead back to the app");
  }
  if (!code) throw new BadRequestError("This sign-in has no code");

  const hasVerifier = request.cookies[verifierCookieName()] !== undefined;
  const supabase = createClient(verifierOnlyCookieMethods(request.cookies));
  clearAuthCookies(request, reply);
  if (!hasVerifier) {
    throw new BadRequestError("This sign-in has expired, start again from the app");
  }

  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (!data.session) {
    request.log.warn(
      { reason: error?.code, status: error?.status },
      "Supabase refused the sign-in code"
    );
    throw new BadRequestError("This sign-in has expired, start again from the app");
  }
  const { session, user } = data;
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

  if (user.app_metadata.provider === "spotify") {
    const { provider_token, provider_refresh_token } = session;
    if (!provider_token || !provider_refresh_token) {
      throw new BadRequestError("Spotify did not share access to your account");
    }
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 1);
    await store.bindService(profileId, serviceIds.spotify, {
      accessToken: provider_token,
      refreshToken: provider_refresh_token,
      expiresAt: expiresAt.toISOString(),
    });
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
