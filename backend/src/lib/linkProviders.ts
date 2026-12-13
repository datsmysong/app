import { createHash } from "node:crypto";
import { backendUrl } from "./apiUrl";
import { HttpError } from "./errors";
import type { ServiceTokens } from "./store";

export const linkableServices = ["spotify", "soundcloud"] as const;
export type LinkableService = (typeof linkableServices)[number];

/** The `streaming_services` row of each service. */
export const serviceIds: Record<LinkableService, string> = {
  spotify: "a2d17b25-d87e-42af-9e79-fd4df6b59222",
  soundcloud: "c99631a2-f06c-4076-80c2-13428944c3a8",
};

/**
 * The provider would not trade the code for tokens, or could not be reached
 * (`providerStatus` null): details stay in the logs.
 */
export class LinkRefusedError extends HttpError {
  constructor(
    service: LinkableService,
    readonly providerStatus: number | null
  ) {
    super(
      providerStatus === null || providerStatus >= 500 ? 502 : 400,
      `${service === "spotify" ? "Spotify" : "SoundCloud"} did not accept the link, start again from the app`
    );
  }
}

/**
 * Playback is what SpotifyRemote calls today; playlists and liked tracks are
 * asked for now so the features planned on them need no new consent. A link
 * signs no one in, so it skips the email the app's Spotify sign-in asks for.
 * https://developer.spotify.com/documentation/web-api/concepts/scopes
 */
export const spotifyLinkScopes = [
  "user-read-playback-state",
  "user-modify-playback-state",
  "user-read-currently-playing",
  "playlist-read-private",
  "playlist-read-collaborative",
  "playlist-modify-private",
  "playlist-modify-public",
  "user-library-read",
  "user-library-modify",
].join(" ");

const pkceChallenge = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");

type Provider = {
  /** Registered with the provider: SoundCloud only redirects to the root. */
  callbackPath: string;
  authorizeUrl(params: {
    state: string;
    codeVerifier: string;
    redirectUri: string;
  }): URL;
  tokenRequest(params: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): { url: string; body: URLSearchParams };
};

const providers: Record<LinkableService, Provider> = {
  spotify: {
    callbackPath: "/auth/callback/bind/spotify",
    authorizeUrl: ({ state, codeVerifier, redirectUri }) => {
      const url = new URL("https://accounts.spotify.com/authorize");
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: process.env.SPOTIFY_CLIENT_ID ?? "",
        redirect_uri: redirectUri,
        code_challenge_method: "S256",
        code_challenge: pkceChallenge(codeVerifier),
        state,
        scope: spotifyLinkScopes,
      }).toString();
      return url;
    },
    tokenRequest: ({ code, codeVerifier, redirectUri }) => ({
      url: "https://accounts.spotify.com/api/token",
      body: new URLSearchParams({
        client_id: process.env.SPOTIFY_CLIENT_ID ?? "",
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      }),
    }),
  },
  // https://developers.soundcloud.com/docs/api/guide#authentication
  soundcloud: {
    callbackPath: "/",
    authorizeUrl: ({ state, codeVerifier, redirectUri }) => {
      const url = new URL("https://secure.soundcloud.com/authorize");
      url.search = new URLSearchParams({
        client_id: process.env.SOUNDCLOUD_CLIENT_ID ?? "",
        redirect_uri: redirectUri,
        response_type: "code",
        code_challenge: pkceChallenge(codeVerifier),
        code_challenge_method: "S256",
        state,
      }).toString();
      return url;
    },
    tokenRequest: ({ code, codeVerifier, redirectUri }) => ({
      url: "https://secure.soundcloud.com/oauth/token",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: process.env.SOUNDCLOUD_CLIENT_ID ?? "",
        client_secret: process.env.SOUNDCLOUD_CLIENT_SECRET ?? "",
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
        code,
      }),
    }),
  },
};

const redirectUri = (service: LinkableService) =>
  service === "soundcloud"
    ? backendUrl()
    : backendUrl() + providers[service].callbackPath;

export function authorizeUrl(
  service: LinkableService,
  params: { state: string; codeVerifier: string }
): URL {
  return providers[service].authorizeUrl({
    ...params,
    redirectUri: redirectUri(service),
  });
}

/** Trades the code the provider sent back for the person's tokens. */
export async function exchangeCode(
  service: LinkableService,
  { code, codeVerifier }: { code: string; codeVerifier: string }
): Promise<ServiceTokens> {
  const request = providers[service].tokenRequest({
    code,
    codeVerifier,
    redirectUri: redirectUri(service),
  });
  const response = await fetch(request.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      accept: "application/json; charset=utf-8",
    },
    body: request.body,
  }).catch(() => null);
  if (!response) throw new LinkRefusedError(service, null);
  if (!response.ok) throw new LinkRefusedError(service, response.status);

  const token = (await response.json().catch(() => null)) as {
    access_token?: unknown;
    refresh_token?: unknown;
  } | null;
  if (
    typeof token?.access_token !== "string" ||
    typeof token.refresh_token !== "string"
  ) {
    throw new LinkRefusedError(service, response.status);
  }

  const expiresAt = new Date();
  expiresAt.setHours(expiresAt.getHours() + 1);
  return {
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: expiresAt.toISOString(),
  };
}
