import type { QueueAddRefusal, QueueAddResult } from "commons/socket.io-types";

/** How long the server has to answer before the app gives up on an add. */
export const QUEUE_ADD_TIMEOUT_MS = 10_000;

const refusalMessages: Record<QueueAddRefusal, string> = {
  "too-long":
    "Cette musique dépasse la durée maximale fixée par l'hôte. Choisissez-en une plus courte.",
  "too-many-tracks":
    "Vous avez atteint la limite de musiques dans la file d'attente. Attendez qu'une des vôtres soit jouée pour en ajouter une autre.",
  "already-queued": "Cette musique est déjà dans la file d'attente.",
  "queue-full":
    "La file d'attente est pleine. Réessayez quand quelques musiques auront été jouées.",
  "not-a-track":
    "Cette musique est introuvable sur le service de la salle. Choisissez-en une autre.",
  unavailable:
    "Impossible d'ajouter la musique pour le moment. Réessayez dans quelques instants.",
};

const noAnswerMessage =
  "Impossible d'ajouter la musique. Vérifiez votre connexion et réessayez.";

export type QueueAddFeedback =
  { added: true } | { added: false; message: string };

/**
 * What the member sees once the server answered `queue:add`, or did not
 * answer in time (`timedOut`).
 */
export function queueAddFeedback(
  timedOut: Error | null,
  result: QueueAddResult | undefined
): QueueAddFeedback {
  if (timedOut || !result) return { added: false, message: noAnswerMessage };
  if (result.added) return { added: true };
  return {
    added: false,
    message: refusalMessages[result.reason] ?? refusalMessages.unavailable,
  };
}
