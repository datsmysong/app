import { createClient } from "@supabase/supabase-js";
import { FastifyReply, FastifyRequest } from "fastify";
import { BadRequestError, ConflictError } from "../lib/errors";

export const registerSchema = {
  body: {
    type: "object",
    required: ["email", "password", "username"],
    properties: {
      email: { type: "string", format: "email", maxLength: 254 },
      // At most 72 bytes too, checked in the handler: Supabase Auth hashes
      // with bcrypt, which ignores anything past them.
      password: { type: "string", minLength: 8, maxLength: 72 },
      username: { type: "string", pattern: "^[a-zA-Z0-9]{3,15}$" },
      // The app sends an empty display name when none was typed.
      displayName: {
        anyOf: [
          { type: "string", maxLength: 0 },
          { type: "string", minLength: 3, maxLength: 20 },
        ],
      },
    },
  },
} as const;

type Body = {
  email: string;
  password: string;
  username: string;
  displayName?: string;
};

const PASSWORD_MAX_BYTES = 72;

/** The same answer whether or not the email already has an account. */
const CHECK_YOUR_EMAIL = {
  message: "Confirm your account with the link sent to your email address",
};

export default async function AuthRegisterPOST(
  request: FastifyRequest,
  reply: FastifyReply
) {
  const { email, password, username, displayName } = request.body as Body;
  if (Buffer.byteLength(password, "utf8") > PASSWORD_MAX_BYTES) {
    throw new BadRequestError("Choose a password of at most 72 bytes");
  }
  const store = request.server.store;

  if (await store.isUsernameTaken(username)) {
    throw new ConflictError("This username is taken");
  }

  const signUp = await signUpWithEmail(email, password);
  if (signUp.outcome === "refused") {
    request.log.warn({ reason: signUp.reason }, "Supabase refused a sign-up");
    throw new BadRequestError("Registration failed");
  }
  if (
    signUp.outcome === "email-taken" ||
    (await store.profileIdForAccount(signUp.accountId))
  ) {
    return reply.send(CHECK_YOUR_EMAIL);
  }

  const created = await store.createProfile({
    accountId: signUp.accountId,
    nickname: displayName || username,
    username,
  });
  if (created.outcome === "username-taken") {
    // Signing up again with another username finishes this account.
    throw new ConflictError("This username is taken");
  }
  return reply.send(CHECK_YOUR_EMAIL);
}

const EMAIL_TAKEN_CODES = new Set(["user_already_exists", "email_exists"]);

type SignUpResult =
  | { outcome: "signed-up"; accountId: string }
  | { outcome: "email-taken" }
  | { outcome: "refused"; reason: string | undefined };

/**
 * Signs up as a visitor would, on a client of its own: a session it might
 * return must never replace the service key other routes use.
 */
async function signUpWithEmail(
  email: string,
  password: string
): Promise<SignUpResult> {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_ANON_KEY");
  }
  const visitor = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_ANON_KEY,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    }
  );
  const { data, error } = await visitor.auth.signUp({
    email,
    password,
    options: { emailRedirectTo: process.env.FRONTEND_URL },
  });
  // With email confirmation off, Supabase says so; with it on, it answers
  // with a made-up user that has no identity, so that the address stays private.
  if (error?.code && EMAIL_TAKEN_CODES.has(error.code)) {
    return { outcome: "email-taken" };
  }
  if (error || !data.user) return { outcome: "refused", reason: error?.code };
  if (data.user.identities?.length === 0) return { outcome: "email-taken" };
  return { outcome: "signed-up", accountId: data.user.id };
}
