import { FastifyReply, FastifyRequest } from "fastify";
import { startLink, takeLinkFlow } from "../lib/accountLinks";
import { caller } from "../lib/auth-utils";
import { BadRequestError, ForbiddenError } from "../lib/errors";
import {
  authorizeUrl,
  exchangeCode,
  linkableServices,
  serviceIds,
  type LinkableService,
} from "../lib/linkProviders";
import { randomToken } from "../lib/oneTimeStore";
import { redirectCarryingSecret, signInRouteOptions } from "../lib/security";
import { appDestination } from "../lib/signInDestinations";

// How a link travels from its start to its binding: lib/accountLinks.ts.

export const linkStartSchema = {
  params: {
    type: "object",
    required: ["service"],
    properties: { service: { type: "string", enum: linkableServices } },
  },
  body: {
    type: "object",
    required: ["returnTo"],
    properties: {
      returnTo: { type: "string", maxLength: 2048 },
      // Spotify scopes, as the app asks for them at sign-in.
      scopes: {
        type: "string",
        maxLength: 1000,
        pattern: "^[a-z-]+( [a-z-]+)*$",
      },
    },
  },
} as const;

/** Starts linking a service to the caller's profile: answers the provider page to open. */
export async function AuthLinkStartPOST(
  request: FastifyRequest,
  reply: FastifyReply
) {
  const { service } = request.params as { service: LinkableService };
  const { returnTo, scopes } = request.body as {
    returnTo: string;
    scopes?: string;
  };
  const destination = appDestination(returnTo);
  if (!destination) throw new BadRequestError("This address is not the app's");

  const codeVerifier = randomToken();
  const state = startLink(
    request,
    reply,
    {
      service,
      profileId: caller(request).profileId,
      codeVerifier,
      returnTo: destination.url.href,
    },
    destination
  );
  return { url: authorizeUrl(service, { state, codeVerifier, scopes }).href };
}

/** The provider's redirects back, which answer JSON or redirect. */
export const linkCallbackOptions = {
  ...signInRouteOptions,
  schema: {
    querystring: {
      type: "object",
      properties: {
        code: { type: "string", maxLength: 2048 },
        state: { type: "string", maxLength: 256 },
      },
    },
  },
};

const unknownLink = () =>
  new BadRequestError("This link has expired, start again from the app");

/** Where the provider sends the browser back, for `service`. */
export const AuthLinkCallbackGET =
  (service: LinkableService) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { code, state } = request.query as { code?: string; state?: string };
      const flow = takeLinkFlow(request, reply, service, state);
      if (!flow) throw unknownLink();
      // The person declined on the provider's page.
      if (!code) return reply.redirect(flow.returnTo);

      const tokens = await exchangeCode(service, {
        code,
        codeVerifier: flow.codeVerifier,
      });

      if (flow.kind === "web") {
        await request.server.store.bindService(
          flow.profileId,
          serviceIds[service],
          tokens
        );
        return reply.redirect(flow.returnTo);
      }

      const link = request.server.accountLinks.pending.add({
        service,
        profileId: flow.profileId,
        tokens,
      });
      const returnTo = new URL(flow.returnTo);
      returnTo.searchParams.set("link", link);
      return redirectCarryingSecret(reply, returnTo.href);
    };

export const linkCompleteSchema = {
  body: {
    type: "object",
    required: ["link"],
    properties: { link: { type: "string", maxLength: 256 } },
  },
} as const;

/** The native app claims the account its in-app browser linked. */
export async function AuthLinkCompletePOST(
  request: FastifyRequest,
  reply: FastifyReply
) {
  const { link } = request.body as { link: string };
  const pending = request.server.accountLinks.pending.take(link);
  if (!pending) throw unknownLink();
  if (pending.profileId !== caller(request).profileId) {
    throw new ForbiddenError("This link was started from another account");
  }
  await request.server.store.bindService(
    pending.profileId,
    serviceIds[pending.service],
    pending.tokens
  );
  return reply.code(204).send();
}
