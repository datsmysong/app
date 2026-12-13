import { User } from "@supabase/supabase-js";
import * as Linking from "expo-linking";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet } from "react-native";

import { View } from "../../components/Themed";
import Warning from "../../components/Warning";
import Button from "../../components/ui/Button";
import { MediumSubtitle } from "../../components/ui/typography/Paragraphs";
import { H2 } from "../../components/ui/typography/Titles";
import { getParticipant, joinRoom } from "../../lib/room-utils";
import { appPath, withReturnTo } from "../../lib/signInReturn";
import { supabase } from "../../lib/supabase";
import { useSupabaseUserHook } from "../../lib/useSupabaseUser";
import { getUserProfile } from "../../lib/userProfile";

type Room = { id: string; name: string };
type Profile = NonNullable<Awaited<ReturnType<typeof getUserProfile>>>;

// Opening a link never joins by itself: joining shows the user's profile to
// the room, so it waits for an explicit tap.
type JoinState =
  | { phase: "loading" }
  | { phase: "signedOut" }
  | { phase: "notFound" }
  | { phase: "loadFailed" }
  | { phase: "confirming"; room: Room; profile: Profile }
  | { phase: "joining"; room: Room; profile: Profile }
  | { phase: "joinFailed"; room: Room; profile: Profile };

type Lookup = { state: JoinState } | { memberOf: string };

async function lookUpRoom(roomCode: string, user: User): Promise<Lookup> {
  const profile = await getUserProfile(user.id);
  if (!profile) return { state: { phase: "loadFailed" } };

  const { data: room, error } = await supabase
    .from("rooms")
    .select("id, name")
    .eq("code", roomCode)
    .eq("is_active", true)
    .maybeSingle();

  if (error) return { state: { phase: "loadFailed" } };
  if (!room) return { state: { phase: "notFound" } };

  // Already a member: the user agreed when they joined.
  const { data: participant } = await getParticipant(room.id, profile);
  if (participant?.length) return { memberOf: room.id };

  return { state: { phase: "confirming", room, profile } };
}

export default function JoinPage() {
  const { roomCode } = useLocalSearchParams<{ roomCode: string }>();
  const user = useSupabaseUserHook();
  const currentPageLink = Linking.useURL();
  const [attempt, setAttempt] = useState(0);

  // A result belongs to one lookup: a new code, user or retry makes it stale,
  // so an older answer can neither show nor redirect.
  const lookupKey = `${roomCode}:${user?.id}:${attempt}`;
  const [result, setResult] = useState<{ key: string; state: JoinState }>();
  const currentKey = useRef(lookupKey);
  useEffect(() => {
    currentKey.current = lookupKey;
    return () => {
      currentKey.current = "";
    };
  }, [lookupKey]);

  useEffect(() => {
    if (!user) return;
    lookUpRoom(roomCode, user).then((lookup) => {
      if (currentKey.current !== lookupKey) return;
      if ("memberOf" in lookup) router.replace(`/rooms/${lookup.memberOf}`);
      else setResult({ key: lookupKey, state: lookup.state });
    });
  }, [lookupKey, roomCode, user]);

  async function handleJoin(room: Room, profile: Profile) {
    const key = lookupKey;
    setResult({ key, state: { phase: "joining", room, profile } });
    const { error } = await joinRoom(room.id, profile, false);
    if (currentKey.current !== key) return;
    if (error) {
      return setResult({ key, state: { phase: "joinFailed", room, profile } });
    }
    router.replace(`/rooms/${room.id}`);
  }

  function handleBack() {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }

  // On the web, the same link can open the installed app instead.
  function getAppLink(): string {
    if (process.env.NODE_ENV === "production") {
      return `datsmysong://join/${roomCode}`;
    }
    if (!currentPageLink) return "";
    const host = currentPageLink.split("/").slice(2, 3).join("/");
    return `exp://${host}/--/join/${roomCode}`;
  }

  const backButton = (
    <Button block type="outline" onPress={handleBack}>
      Retour
    </Button>
  );

  // The user is undefined while the session loads, null when signed out.
  const view: JoinState =
    user === null
      ? { phase: "signedOut" }
      : user === undefined || result?.key !== lookupKey
        ? { phase: "loading" }
        : result.state;

  switch (view.phase) {
    case "loading":
      return (
        <View style={[styles.container, styles.centered]}>
          <ActivityIndicator size="large" />
        </View>
      );

    case "signedOut":
      return (
        <View style={styles.container}>
          <View style={styles.text}>
            <H2>Connectez-vous pour rejoindre cette salle</H2>
            <MediumSubtitle>
              Un compte est nécessaire pour écouter avec les autres.
            </MediumSubtitle>
          </View>
          <View style={styles.actions}>
            <Button
              block
              onPress={() =>
                router.push(
                  withReturnTo(
                    "/auth",
                    appPath(`/join/${encodeURIComponent(roomCode)}`)
                  )
                )
              }
            >
              Se connecter
            </Button>
            {Platform.OS === "web" && (
              <Button block type="outline" href={getAppLink()}>
                Ouvrir dans l'application
              </Button>
            )}
            {backButton}
          </View>
        </View>
      );

    case "notFound":
      return (
        <View style={styles.container}>
          <Warning label="Aucune salle n'a été trouvée avec ce code." />
          <View style={styles.actions}>
            <Button block onPress={() => router.replace("/rooms/join")}>
              Saisir un code
            </Button>
            {backButton}
          </View>
        </View>
      );

    case "loadFailed":
      return (
        <View style={styles.container}>
          <Warning label="Impossible de charger la salle. Vérifiez votre connexion, puis réessayez." />
          <View style={styles.actions}>
            <Button block onPress={() => setAttempt((count) => count + 1)}>
              Réessayer
            </Button>
            {backButton}
          </View>
        </View>
      );

    case "confirming":
    case "joining":
    case "joinFailed":
      return (
        <View style={styles.container}>
          <View style={styles.text}>
            <H2>Rejoindre « {view.room.name} » ?</H2>
            <MediumSubtitle>
              Les participants de cette salle verront votre profil.
            </MediumSubtitle>
          </View>
          {view.phase === "joinFailed" && (
            <Warning label="Impossible de rejoindre la salle. Réessayez dans un instant." />
          )}
          <View style={styles.actions}>
            <Button
              block
              loading={view.phase === "joining"}
              onPress={() => handleJoin(view.room, view.profile)}
            >
              Rejoindre la salle
            </Button>
            {Platform.OS === "web" && (
              <Button block type="outline" href={getAppLink()}>
                Ouvrir dans l'application
              </Button>
            )}
            {backButton}
          </View>
        </View>
      );
  }
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: "center",
    padding: 24,
    gap: 32,
  },
  centered: {
    alignItems: "center",
  },
  text: {
    gap: 12,
  },
  actions: {
    gap: 12,
  },
});
