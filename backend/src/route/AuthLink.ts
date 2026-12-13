import { FastifyReply, FastifyRequest } from "fastify";
import {
  holdPendingLink,
  startLink,
  takeLinkFlow,
  takePendingLink,
} from "../lib/accountLinks";
import { caller } from "../lib/auth-utils";
import { BadRequestError } from "../lib/errors";
import {
  authorizeUrl,
  exchangeCode,
  LinkRefusedError,
  linkableServices,
  serviceIds,
  type LinkableService,
} from "../lib/linkProviders";
import { randomToken } from "../lib/oneTimeStore";
import { redirectCarryingSecret, signInRouteOptions } from "../lib/security";
import {
  appDestination,
  declinedOrFailed,
  returnUnfinished,
  type Unfinished,
} from "../lib/signInDestinations";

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
    properties: { returnTo: { type: "string", maxLength: 2048 } },
  },
} as const;

/** Starts linking a service to the caller's profile: answers the provider page to open. */
export async function AuthLinkStartPOST(
  request: FastifyRequest,
  reply: FastifyReply
) {
  const { service } = request.params as { service: LinkableService };
  const { returnTo } = request.body as { returnTo: string };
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
  return { url: authorizeUrl(service, { state, codeVerifier }).href };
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
        // Set by the provider when the person or the provider refused.
        error: { type: "string", maxLength: 256 },
      },
    },
  },
};

// Without a flow, nothing says which app to go back to.
const unknownLink = () =>
  new BadRequestError("This link has expired, start again from the app");

/**
 * Where the provider sends the browser back, for `service`. Once the flow is
 * known, a link that cannot finish goes back to its app, saying why.
 */
export const AuthLinkCallbackGET =
  (service: LinkableService) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { code, state, error } = request.query as {
        code?: string;
        state?: string;
        error?: string;
      };
      const flow = takeLinkFlow(request, reply, service, state);
      if (!flow) throw unknownLink();
      const unfinished = (reason: Unfinished) =>
        returnUnfinished(reply, new URL(flow.returnTo), "link_error", reason);
      if (!code) return unfinished(declinedOrFailed(error));

      let tokens;
      try {
        tokens = await exchangeCode(service, {
          code,
          codeVerifier: flow.codeVerifier,
        });
      } catch (refusal) {
        if (!(refusal instanceof LinkRefusedError)) throw refusal;
        request.log.warn(
          { service, providerStatus: refusal.providerStatus },
          "The provider did not trade the link's code"
        );
        return unfinished("failed");
      }

      if (flow.kind === "web") {
        await request.server.store.bindService(
          flow.profileId,
          serviceIds[service],
          tokens
        );
        return reply.redirect(flow.returnTo);
      }

      const link = holdPendingLink(request, {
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
  const pending = takePendingLink(request, link, caller(request).profileId);
  if (!pending) throw unknownLink();
  await request.server.store.bindService(
    pending.profileId,
    serviceIds[pending.service],
    pending.tokens
  );
  return reply.code(204).send();
}
