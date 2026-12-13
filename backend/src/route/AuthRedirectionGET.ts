import { createHash } from "node:crypto";
import type { FastifyHelmetOptions } from "@fastify/helmet";
import { FastifyReply, FastifyRequest } from "fastify";
import { BadRequestError } from "../lib/errors";
import { signInRateLimit } from "../lib/security";
import { supabaseAuthorizeUrl } from "../lib/signInDestinations";
import { keepSignInProvider, verifierCookieName } from "../lib/supabaseCookies";

/**
 * The app opens this page with the Supabase sign-in URL in `redirect_url` and
 * its PKCE verifier in the fragment, which never reaches a server. The page
 * keeps the verifier in a cookie for `/auth/callback`, then moves on to
 * Supabase. It needs the API's origin: that is where the callback reads it.
 */
export default function AuthRedirectionGET(
  request: FastifyRequest,
  reply: FastifyReply
) {
  const target = supabaseAuthorizeUrl(redirectUrlParameter(request.url));
  if (!target) throw new BadRequestError("This sign-in link is not valid");

  keepSignInProvider(reply, target.searchParams.get("provider"));
  const settings = { target: target.href, verifierCookie: verifierCookieName() };
  return reply.type("text/html").send(page(settings));
}

/**
 * Builds before this change sent the Supabase URL unencoded, so its own `&`
 * split it across several parameters: like they expect, `redirect_url` runs
 * to the end of the query string.
 */
function redirectUrlParameter(url: string): string | undefined {
  const query = url.split("?").slice(1).join("?");
  if (!query.startsWith("redirect_url=")) return undefined;
  const value = query.slice("redirect_url=".length);
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

/** Reads nothing but the verifier from the URL, and only goes where the server said. */
const script = `
const settings = JSON.parse(document.getElementById("settings").textContent);
const verifier = new URLSearchParams(location.hash.slice(1)).get("code_verifier");
if (verifier && /^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = settings.verifierCookie + "=" + verifier +
    "; Path=/auth/callback; Max-Age=600; SameSite=Lax" + secure;
  location.replace(settings.target);
} else {
  document.getElementById("status").textContent =
    "Ce lien de connexion n'est plus valide. Relancez la connexion depuis l'application.";
  document.getElementById("loader").hidden = true;
}
`;

const scriptHash = createHash("sha256").update(script).digest("base64");

/**
 * Only this page's own script runs, so no URL can turn into code here. The
 * page loads nothing from elsewhere, not even a font, so a proxy that ignores
 * `no-transform` and rewrites one cannot break it.
 */
export const redirectionPageOptions = {
  config: { rateLimit: signInRateLimit },
  helmet: {
    // The sign-in popup keeps its opener, which the app's browser session watches.
    crossOriginOpenerPolicy: false,
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        scriptSrc: [`'sha256-${scriptHash}'`],
        styleSrc: ["'unsafe-inline'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
      },
    },
  } satisfies FastifyHelmetOptions,
};

/** JSON that cannot close the `<script>` element it sits in. */
export const inertJson = (value: unknown) =>
  JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");

/**
 * `data-cfasync="false"` keeps Cloudflare's Rocket Loader from deferring the
 * script behind its own loader, which the policy blocks, should it ever
 * ignore `no-transform`.
 */
const page = (settings: { target: string; verifierCookie: string }) => `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Connexion</title>
    <style>
      body {
        margin: 0;
        padding: 0;
      }
      .main {
        height: 100dvh;
        display: flex;
        justify-content: center;
        align-items: center;
        padding: 0px 51px;
      }
      .central {
        width: 100%;
        display: flex;
        flex-direction: row;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
      }
      .central span {
        font-size: 24px;
        font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
        font-weight: 500;
        max-width: 320px;
      }
      .loader {
        flex: none;
        border: 4px solid #f3f3f3;
        border-top: 4px solid #1a1a1a;
        border-radius: 50%;
        width: 30px;
        height: 30px;
        animation: spin 2s linear infinite;
      }
      @keyframes spin {
        0% { transform: rotate(0deg); }
        100% { transform: rotate(360deg); }
      }
    </style>
  </head>
  <body>
    <div class="main">
      <div class="central">
        <span id="status">Redirection en cours...</span>
        <div class="loader" id="loader"></div>
      </div>
    </div>
    <script type="application/json" id="settings">${inertJson(settings)}</script>
    <script data-cfasync="false">${script}</script>
  </body>
</html>`;
