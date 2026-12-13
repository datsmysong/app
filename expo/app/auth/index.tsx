import { router, useLocalSearchParams } from "expo-router";
import { Envelope } from "phosphor-react-native";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import ConnectWithGoogle from "./connect-with-google";
import ConnectWithSpotify from "./connect-with-spotify";
import Separator from "../../components/Separator";
import Warning from "../../components/Warning";
import Button from "../../components/ui/Button";
import { H1 } from "../../components/ui/typography/Titles";
import { signInWithProvider } from "../../lib/providerMethods";
import {
  appPath,
  stashedReturnPath,
  withReturnTo,
} from "../../lib/signInReturn";
import {
  asUnfinished,
  signInMessages,
  type Unfinished,
} from "../../lib/unfinished";

type Pending = Parameters<typeof signInWithProvider>[0]["provider"];

export default function Onboarding() {
  const params = useLocalSearchParams();
  // A web sign-in that came back unfinished has no `returnTo` in its address,
  // only in the tab: a retry still leads back there.
  const [returnTo] = useState(
    () => appPath(params.returnTo) ?? stashedReturnPath()
  );
  // A web sign-in that could not finish comes back here with its reason.
  const [unfinished, setUnfinished] = useState<Unfinished | null>(
    asUnfinished(params.sign_in_error)
  );
  const [pending, setPending] = useState<Pending | null>(null);

  const signIn = async (
    signInWith: Omit<Parameters<typeof signInWithProvider>[0], "returnTo">
  ) => {
    setUnfinished(null);
    setPending(signInWith.provider);
    const reason = await signInWithProvider({ ...signInWith, returnTo });
    setPending(null);
    setUnfinished(reason);
  };

  return (
    <View style={styles.container}>
      <View style={styles.titleContainer}>
        <H1>datsmysong</H1>
      </View>
      <View
        style={[styles.container, { maxWidth: 400, alignItems: "stretch" }]}
      >
        {unfinished && (
          <Warning
            variant={unfinished === "cancelled" ? "warning" : "error"}
            label={signInMessages[unfinished]}
          />
        )}
        <ConnectWithGoogle onPress={signIn} loading={pending === "google"} />
        <ConnectWithSpotify onPress={signIn} loading={pending === "spotify"} />
        <View style={styles.containerWithDivider}>
          <Separator />
          <Text style={{ marginHorizontal: 10 }}>ou</Text>
          <Separator />
        </View>
        <Button
          prependIcon={<Envelope />}
          type="outline"
          onPress={() => router.push(withReturnTo("/auth/login", returnTo))}
          block
        >
          Rejoindre avec l'email
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    gap: 20,
    alignItems: "center",
    padding: 15,
    paddingHorizontal: 10,
  },
  buttonContainer: {
    alignItems: "center",
  },
  titleContainer: {
    marginVertical: 50,
  },
  containerWithDivider: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    width: "80%",
    alignSelf: "center",
  },
});
