// Imports nothing: server.ts loads it before Sentry instruments Fastify.

/**
 * A URL as the logs may keep it: query strings carry sign-in codes, states,
 * link ids and return addresses, so none is written down.
 */
export const loggableUrl = (url: string | undefined) => {
  if (url === undefined) return undefined;
  const query = url.indexOf("?");
  return query === -1 ? url : `${url.slice(0, query)}?[redacted]`;
};

/** A Sentry event, without the query string of the request it comes from. */
export function withoutRequestQuery<
  Event extends { request?: { url?: string; query_string?: unknown } },
>(event: Event): Event {
  if (event.request) {
    event.request.url = loggableUrl(event.request.url);
    delete event.request.query_string;
  }
  return event;
}
