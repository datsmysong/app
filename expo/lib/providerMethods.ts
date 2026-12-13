import AsyncStorage from "@react-native-async-storage/async-storage";
import { Provider } from "@supabase/supabase-js";
import { makeRedirectUri } from "expo-auth-session";
import * as Device from "expo-device";
import * as Linking from "expo-linking";
import { type Href, router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";

import { apiFetch } from "./api";
import { apiEndpoint } from "./apiUrl";
import { stashReturnPath } from "./signInReturn";
import { supabase } from "./supabase";
import { asUnfinished, type Unfinished } from "./unfinished";
import Alert from "../components/Alert";

WebBrowser.maybeCompleteAuthSession(); // required for web only
const redirectUrl = makeRedirectUri();

type ProviderSignIn = { provider: Provider; scopes?: string };

/** A sign-in button: the screen starts the sign-in, and shows how it ended. */
export type ProviderButtonProps = {
  onPress: (signIn: ProviderSignIn) => void;
  loading: boolean;
};

/**
 * Signs in with `provider`, then the auth layout opens `returnTo` or the
 * home screen. Answers why the sign-in did not finish, when the app should
 * say so; null when it did, when the page left for the provider, or when the
 * person closed the sign-in window.
 */
export const signInWithProvider = async ({
  provider,
  scopes,
  returnTo,
}: ProviderSignIn & { returnTo: Href | null }): Promise<Unfinished | null> => {
  // Get from auth manager the url to redirect the user to Spotify
  // and a cookie to verify the user later
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: {
      skipBrowserRedirect: true,
      redirectTo: encodeURI(
        apiEndpoint("/auth/callback?redirect_url=" + redirectUrl)
      ),
      scopes,
    },
  });
  if (error || !data?.url) return "failed";

  // Backend need verify the user, so we use it to add the cookie on the WebBrowser
  // with the route /auth/redirection, who will redirect to the Spotify auth page with the code verifier
  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
  if (!supabaseUrl) throw new Error("No supabaseUrl");
  const supabaseProjectId = supabaseUrl.split(".")[0].split("//")[1];

  const codeVerifier: string | null = await getCookie(
    "sb-" + supabaseProjectId + "-auth-token-code-verifier"
  );
  if (!codeVerifier) return "failed";
  const urlEncodedCodeVerifier = encodeURIComponent(
    codeVerifier.replace(/"/g, "")
  );

  const urlBackendRedirection =
    apiEndpoint("/auth/redirection?redirect_url=") +
    encodeURIComponent(data.url) +
    "#code_verifier=" +
    urlEncodedCodeVerifier;

  if (Platform.OS === "web" && Device.osName !== "Windows") {
    // WebBrowser.openAuthSessionAsync opens a new tab on mobile browsers,
    // which never comes back to the app: this tab goes to the provider and
    // back instead, and the auth layout takes the session from the URL.
    stashReturnPath(returnTo);
    window.location.href = urlBackendRedirection;
    return null;
  }

  const webBrowser = await WebBrowser.openAuthSessionAsync(
    urlBackendRedirection,
    redirectUrl
  );
  if (webBrowser.type !== "success") return null;

  const tokens = webBrowser.url.split("#tokens=")[1];
  if (!tokens) {
    return (
      asUnfinished(Linking.parse(webBrowser.url).queryParams?.sign_in_error) ??
      "failed"
    );
  }
  const [refresh_token, access_token] = tokens.split(";");
  const { error: sessionError } = await supabase.auth.setSession({
    access_token: decodeURIComponent(access_token),
    refresh_token: decodeURIComponent(refresh_token),
  });
  if (sessionError) return "failed";
  WebBrowser.maybeCompleteAuthSession(); // required for web only
  return null;
};

const linkableServices: Record<string, "spotify" | "soundcloud"> = {
  Spotify: "spotify",
  SoundCloud: "soundcloud",
};

/**
 * Links `serviceName` to the signed-in account. Answers why the link did not
 * finish when the native app learns it; the web app comes back to the
 * integrations screen with `link_error` instead.
 */
export const bindServiceToAccount = async (
  serviceName: string
): Promise<Unfinished | null> => {
  const service = linkableServices[serviceName];
  if (!service) {
    Alert.alert("Ce service n'est pas encore disponible");
    return null;
  }

  // The web app comes back to this page; the native app gets the link back
  // from its auth session and completes it with its own session.
  const returnTo =
    Platform.OS === "web"
      ? makeRedirectUri({ path: "profile/account/integration" })
      : redirectUrl;
  const url = await startLink(service, returnTo);
  if (!url) {
    Alert.alert(
      "Impossible de lier votre compte pour le moment. Vérifiez votre connexion et réessayez."
    );
    return null;
  }

  if (Platform.OS === "web" && Device.osName !== "Windows") {
    // openAuthSessionAsync opens a new tab on mobile browsers, which never
    // comes back to the app: this tab goes to the provider and back instead.
    window.location.href = url;
    return null;
  }

  const result = await WebBrowser.openAuthSessionAsync(url, returnTo);
  if (result.type === "success") {
    const { link, link_error } = Linking.parse(result.url).queryParams ?? {};
    const unfinished = asUnfinished(link_error);
    if (unfinished) return unfinished;
    // Only the native app gets a link to complete; the web binds at once.
    if (
      Platform.OS !== "web" &&
      typeof link === "string" &&
      !(await completeLink(link))
    ) {
      Alert.alert(
        "La liaison de votre compte n'a pas abouti. Touchez « Lier mon compte » pour recommencer."
      );
    }
  }
  router.replace("/profile");
  return null;
};

/** The provider page to open, or null when the API could not be reached or refused. */
const startLink = async (service: string, returnTo: string) => {
  try {
    const response = await apiFetch(`/auth/link/${service}/start`, {
      method: "POST",
      // On web, the backend keeps the link's state in a cookie of this browser.
      credentials: "include",
      body: JSON.stringify({ returnTo }),
    });
    if (!response.ok) return null;
    const { url } = await response.json();
    return typeof url === "string" ? url : null;
  } catch {
    return null;
  }
};

/** Whether the API bound the account the in-app browser linked. */
const completeLink = async (link: string) => {
  try {
    const response = await apiFetch("/auth/link/complete", {
      method: "POST",
      body: JSON.stringify({ link }),
    });
    return response.ok;
  } catch {
    return false;
  }
};

const getCookie = async (key: string): Promise<string | null> => {
  if (Platform.OS === "web") {
    if (typeof localStorage === "undefined") {
      return null;
    }
    return localStorage.getItem(key);
  }
  return await AsyncStorage.getItem(key);
};
