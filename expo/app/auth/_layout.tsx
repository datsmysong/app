import * as Linking from "expo-linking";
import {
  Redirect,
  Stack,
  useGlobalSearchParams,
  useRootNavigation,
  useRouter,
} from "expo-router";
import { useEffect, useState } from "react";

import ApplicationLoadingScreen from "../../components/ApplicationLoadingScreen";
import {
  appPath,
  stashReturnPath,
  stashedReturnPath,
} from "../../lib/signInReturn";
import { supabase } from "../../lib/supabase";
import { useSupabaseUserHook } from "../../lib/useSupabaseUser";

export default function TabLayout() {
  const user = useSupabaseUserHook();

  const router = useRouter();
  const navigation = useRootNavigation();
  const url = Linking.useURL();
  // Every screen of this stack carries `returnTo`; a web sign-in that left
  // for the provider's page kept it in the tab instead.
  const { returnTo } = useGlobalSearchParams();
  const [stashed] = useState(stashedReturnPath);
  const destination = appPath(returnTo) ?? stashed ?? "/(tabs)/";

  useEffect(() => {
    if (user) stashReturnPath(null);
  }, [user]);

  useEffect(() => {
    (async () => {
      if (!url || !navigation || !router) return;

      const tokens = url.split("#tokens=")[1];
      if (!tokens) return;
      const [refresh_token, access_token] = tokens.split(";");
      // clear the url history to avoid the user to go back to the login page & delete the refresh_token from the url
      // router.replace clear not the history
      const state = navigation.getState();
      navigation.reset({
        ...state,
        routes: state.routes.map((route) => ({ ...route, state: undefined })),
      });

      // Once signed in, this layout redirects to the destination.
      const { error } = await supabase.auth.setSession({
        access_token: decodeURIComponent(access_token),
        refresh_token: decodeURIComponent(refresh_token),
      });
      if (error) {
        router.replace({
          pathname: "/auth",
          params: { sign_in_error: "failed" },
        });
      }
    })();
  }, [url]);

  if (user === undefined) return <ApplicationLoadingScreen />;

  if (user) return <Redirect href={destination} />;

  return (
    <Stack>
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen
        name="login"
        options={{ presentation: "modal", title: "Connexion" }}
      />
      <Stack.Screen
        name="register"
        options={{ presentation: "modal", title: "Inscription" }}
      />
    </Stack>
  );
}
