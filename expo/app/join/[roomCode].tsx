import { UserProfile } from "commons/database-types-utils";
import * as Linking from "expo-linking";
import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet } from "react-native";

import { View } from "../../components/Themed";
import Warning from "../../components/Warning";
import Button from "../../components/ui/Button";
import { MediumSubtitle } from "../../components/ui/typography/Paragraphs";
import { H2 } from "../../components/ui/typography/Titles";
import { getParticipant, joinRoom } from "../../lib/room-utils";
import { supabase } from "../../lib/supabase";
import { useUserProfile } from "../../lib/userProfile";

type Room = { id: string; name: string };

// Opening a link never joins by itself: joining shows the user's profile to
// the room, so it waits for an explicit tap.
type JoinState =
  | { phase: "loading" }
  | { phase: "signedOut" }
  | { phase: "notFound" }
  | { phase: "loadFailed" }
  | { phase: "confirming"; room: Room }
  | { phase: "joining"; room: Room }
  | { phase: "joinFailed"; room: Room };

export default function JoinPage() {
  const { roomCode } = useLocalSearchParams<{ roomCode: string }>();
  const userProfile = useUserProfile();
  const currentPageLink = Linking.useURL();
  const [state, setState] = useState<JoinState>({ phase: "loading" });

  // Resolves where the link leads. Returns nothing when it redirects.
  const resolveRoom = useCallback(
    async (profile: UserProfile): Promise<JoinState | undefined> => {
      const { data: room, error } = await supabase
        .from("rooms")
        .select("id, name")
        .eq("code", roomCode)
        .eq("is_active", true)
        .maybeSingle();

      if (error) return { phase: "loadFailed" };
      if (!room) return { phase: "notFound" };

      // Already a member: the user agreed when they joined.
      const { data: participant } = await getParticipant(room.id, profile);
      if (participant?.length) {
        router.replace(`/rooms/${room.id}`);
        return undefined;
      }
      return { phase: "confirming", room };
    },
    [roomCode]
  );

  useEffect(() => {
    if (!userProfile) return;
    let isCurrent = true;
    resolveRoom(userProfile).then((next) => {
      if (isCurrent && next) setState(next);
    });
    return () => {
      isCurrent = false;
    };
  }, [resolveRoom, userProfile]);

  async function handleRetry() {
    if (!userProfile) return;
    setState({ phase: "loading" });
    const next = await resolveRoom(userProfile);
    if (next) setState(next);
  }

  async function handleJoin(room: Room) {
    setState({ phase: "joining", room });
    const { error } = await joinRoom(room.id, userProfile ?? null, false);
    if (error) return setState({ phase: "joinFailed", room });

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

  // The profile is undefined while the session loads, null when signed out.
  const view: JoinState =
    userProfile === null
      ? { phase: "signedOut" }
      : userProfile === undefined
        ? { phase: "loading" }
        : state;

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
            <Button block onPress={() => router.push("/auth")}>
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
            <Button block onPress={handleRetry}>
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
              onPress={() => handleJoin(view.room)}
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
