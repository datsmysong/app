/**
 * Why a sign-in or an account link came back unfinished, as the API says it
 * in `sign_in_error` or `link_error`.
 */
export type Unfinished = "expired" | "cancelled" | "failed";

export const asUnfinished = (raw: unknown): Unfinished | null =>
  raw === "expired" || raw === "cancelled" || raw === "failed" ? raw : null;

export const signInMessages: Record<Unfinished, string> = {
  expired:
    "La connexion a expiré. Choisissez à nouveau comment vous connecter.",
  cancelled: "La connexion a été annulée. Choisissez comment vous connecter.",
  failed:
    "La connexion n'a pas abouti. Réessayez dans un instant ou choisissez un autre moyen de connexion.",
};

export const linkMessages: Record<Unfinished, string> = {
  expired: "La liaison a expiré. Relancez-la avec « Lier mon compte ».",
  cancelled: "La liaison a été annulée. Votre compte n'est pas lié.",
  failed:
    "La liaison n'a pas abouti. Réessayez dans un instant avec « Lier mon compte ».",
};
