import type { TestContext } from "node:test";

export type SentRequest = {
  url: string;
  method: string;
  headers: Headers;
  body: string;
};

type Answer = (request: SentRequest) => Response | Promise<Response>;

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * Replaces `fetch` for the test: each request goes to the first answer whose
 * key starts its URL, and every request is recorded. Anything unexpected fails.
 */
export function fakeNetwork(t: TestContext, answers: Record<string, Answer>) {
  const sent: SentRequest[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const recorded = {
      url: request.url,
      method: request.method,
      headers: request.headers,
      body: await request.text(),
    };
    sent.push(recorded);
    const key = Object.keys(answers).find((prefix) => recorded.url.startsWith(prefix));
    if (!key) throw new Error(`Unexpected request to ${recorded.url}`);
    return answers[key](recorded);
  });
  return sent;
}

export const SUPABASE = "http://127.0.0.1:9";

function fakeJwt(sub: string) {
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "HS256" })}.${part({ sub, exp: 4102444800 })}.sig`;
}

/** What Supabase Auth answers a PKCE code exchange with. */
export function supabaseSession(
  accountId: string,
  { provider = "google" }: { provider?: string } = {}
) {
  return {
    access_token: fakeJwt(accountId),
    refresh_token: `refresh-of-${accountId}`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: 4102444800,
    provider_token: provider === "spotify" ? "spotify-access" : null,
    provider_refresh_token: provider === "spotify" ? "spotify-refresh" : null,
    user: {
      id: accountId,
      aud: "authenticated",
      app_metadata: { provider },
      user_metadata: { full_name: "Alice Martin" },
      created_at: "2026-01-01T00:00:00Z",
    },
  };
}
