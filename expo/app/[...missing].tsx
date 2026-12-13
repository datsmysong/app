import { Stack, useCanGoBack, useRouter } from "expo-router";
import ArrowLeft from "phosphor-react-native/src/icons/ArrowLeft";
import House from "phosphor-react-native/src/icons/House";
import LinkBreak from "phosphor-react-native/src/icons/LinkBreak";
import { ScrollView, View } from "react-native";

import Button from "../components/ui/Button";
import { Subtitle } from "../components/ui/typography/Paragraphs";
import { H1 } from "../components/ui/typography/Titles";

export default function NotFoundScreen() {
  const expoRouter = useRouter();
  const canGoBack = useCanGoBack();

  const goBack = () => {
    if (canGoBack) {
      expoRouter.back();
    } else {
      expoRouter.replace("/");
    }
  };

  return (
    <>
      <Stack.Screen options={{ title: "Page introuvable" }} />
      <ScrollView
        contentContainerStyle={{
          flex: 1,
          justifyContent: "center",
          padding: 32,
          gap: 64,
          maxWidth: 512,
        }}
      >
        <View style={{ gap: 16, justifyContent: "center" }}>
          <LinkBreak size={64} />
          <H1>Cette page n'existe pas</H1>
          <Subtitle>
            La page que vous essayez d'atteindre n'existe pas ou a été
            supprimée.
          </Subtitle>
        </View>
        <Button
          onPress={goBack}
          block
          prependIcon={canGoBack ? <ArrowLeft /> : <House />}
        >
          {canGoBack ? "Revenir en arrière" : "Revenir à l'accueil"}
        </Button>
      </ScrollView>
    </>
  );
}
