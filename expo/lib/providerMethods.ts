import AsyncStorage from "@react-native-async-storage/async-storage";
import { Provider } from "@supabase/supabase-js";
import { makeRedirectUri } from "expo-auth-session";
import * as Device from "expo-device";
import * as Linking from "expo-linking";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";

import { apiFetch } from "./api";
import { apiEndpoint } from "./apiUrl";
import { supabase } from "./supabase";
import Alert from "../components/Alert";

WebBrowser.maybeCompleteAuthSession(); // required for web only
const redirectUrl = makeRedirectUri();

export const signInWithProvider = async ({
  provider,
  scopes,
}: {
  provider: Provider;
  scopes?: string;
}) => {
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
  if (error || !data || !data.url) {
    console.error("error", error ? error : "No data url");
    Alert.alert("Une erreur est survenue, impossible de contacter le serveur");
    return;
  }

  // Backend need verify the user, so we use it to add the cookie on the WebBrowser
  // with the route /auth/redirection, who will redirect to the Spotify auth page with the code verifier
  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
  if (!supabaseUrl) throw new Error("No supabaseUrl");
  const supabaseProjectId = supabaseUrl.split(".")[0].split("//")[1];

  const codeVerifier: string | null = await getCookie(
    "sb-" + supabaseProjectId + "-auth-token-code-verifier"
  );
  if (!codeVerifier) throw new Error("No codeVerifier");
  const urlEncodedCodeVerifier = encodeURIComponent(
    codeVerifier.replace(/"/g, "")
  );

  const urlBackendRedirection =
    apiEndpoint("/auth/redirection?redirect_url=") +
    encodeURIComponent(data.url) +
    "#code_verifier=" +
    urlEncodedCodeVerifier;

  if (Platform.OS === "web" && Device.osName !== "Windows") {
    // if (Platform.OS === "web" ) {
    // Second implementation for web browser on mobile:
    // WebBrowser.openAuthSessionAsync doesn't work on mobile web browser (bug, open new tab and not redirect to app at the end of the auth process)
    // So we redirect the user to the backend, and the middleware will support the refresh_token retourned and allowing the session to be refreshed
    window.location.href = urlBackendRedirection;
    return;
  }

  const webBrowser = await WebBrowser.openAuthSessionAsync(
    urlBackendRedirection,
    redirectUrl
  );

  // At end, if all is good, user come back to the app with a refresh_token to fetch new session
  if (webBrowser.type === "success" && webBrowser.url) {
    const tokens = webBrowser.url.split("#tokens=")[1];
    const [refresh_token, access_token] = tokens.split(";");

    const { error } = await supabase.auth.setSession({
      access_token: decodeURIComponent(access_token),
      refresh_token: decodeURIComponent(refresh_token),
    });

    if (!error) {
      WebBrowser.maybeCompleteAuthSession(); // required for web only
      router.replace("/(tabs)");
      return;
    }
    Alert.alert(
      "Une erreur est survenue, l'authentification est impossible pour le moment"
    );
  }
  Alert.alert("Une erreur est survenue avec votre navigateur.");
};

const linkableServices: Record<string, "spotify" | "soundcloud"> = {
  Spotify: "spotify",
  SoundCloud: "soundcloud",
};

export const bindServiceToAccount = async (serviceName: string) => {
  const service = linkableServices[serviceName];
  if (!service) {
    Alert.alert("Ce service n'est pas encore disponible");
    return;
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
    return;
  }

  if (Platform.OS === "web" && Device.osName !== "Windows") {
    // openAuthSessionAsync opens a new tab on mobile browsers, which never
    // comes back to the app: this tab goes to the provider and back instead.
    window.location.href = url;
    return;
  }

  const result = await WebBrowser.openAuthSessionAsync(url, returnTo);
  if (Platform.OS !== "web" && result.type === "success") {
    const link = Linking.parse(result.url).queryParams?.link;
    if (typeof link === "string" && !(await completeLink(link))) {
      Alert.alert(
        "La liaison de votre compte n'a pas abouti. Touchez « Lier mon compte » pour recommencer."
      );
    }
  }
  router.replace("/profile");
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
