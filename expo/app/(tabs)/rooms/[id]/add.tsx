import { JSONTrack } from "commons/backend-types";
import { QueueAddResult } from "commons/socket.io-types";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { FlatList, View } from "react-native";

import { useWebSocket } from "./_layout";
import Alert from "../../../../components/Alert";
import CustomTextInput from "../../../../components/CustomTextInput";
import { Text } from "../../../../components/Themed";
import Library from "../../../../components/room/Library";
import SearchedTrackItem from "../../../../components/room/SearchedTrackItem";
import {
  QUEUE_ADD_TIMEOUT_MS,
  queueAddFeedback,
} from "../../../../lib/queueAddFeedback";
import { useDebounce } from "../../../../lib/useDebounce";
import { useUserProfile } from "../../../../lib/userProfile";

export default function AddTrack() {
  const { id } = useLocalSearchParams();
  const userProfile = useUserProfile();

  const [searchBar, setSearchBar] = useState("");
  const [result, setResult] = useState<JSONTrack[] | null>(null);
  /** The track waiting for the server's answer: one add at a time. */
  const [addingUrl, setAddingUrl] = useState<string | null>(null);
  const socket = useWebSocket();
  // The answer can come after the member left this screen.
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  const debouncedSearchMusic = useDebounce(searchBar, 300);

  useEffect(() => {
    if (debouncedSearchMusic) searchMusic();
  }, [debouncedSearchMusic]);

  const backToRoom = () => {
    if (router.canGoBack()) return router.back();
    const path = ("/(tabs)/rooms/" + id) as any;
    router.push(path);
  };

  const addMusic = (url: string) => {
    if (!socket || addingUrl) return;
    if (!userProfile)
      return Alert.alert(
        "Les utilisateurs anonymes ne sont pas autorisés à accéder à cette fonctionnalité. Veuillez vous connecter."
      );
    setAddingUrl(url);
    // The server says why it refused a track: the member stays here to pick
    // another one.
    socket
      .timeout(QUEUE_ADD_TIMEOUT_MS)
      .emit(
        "queue:add",
        url,
        userProfile.user_profile_id,
        (timedOut: Error | null, answer?: QueueAddResult) => {
          if (!onScreen.current) return;
          setAddingUrl(null);
          const feedback = queueAddFeedback(timedOut, answer);
          if (feedback.added) return backToRoom();
          Alert.alert(feedback.message);
        }
      );
  };

  const searchMusic = () => {
    setResult(null);
    if (!socket) return;
    socket.emit("utils:search", searchBar, (result: JSONTrack[]) => {
      setResult(result);
    });
  };

  return (
    <View
      style={{
        paddingHorizontal: 24,
        paddingTop: 24,
        flex: 1,
        flexDirection: "column",
      }}
    >
      <CustomTextInput
        onChangeText={setSearchBar}
        placeholder="Rechercher"
        onSubmitEditing={searchMusic}
        style={{ marginBottom: 24 }}
        autofocus
      />
      {searchBar ? (
        result === null ? (
          <Text>Loading...</Text>
        ) : result.length === 0 ? (
          <Text>Aucun résultat</Text>
        ) : (
          <FlatList
            data={result}
            renderItem={({ item }) => (
              <SearchedTrackItem
                track={item}
                adding={addingUrl === item.url}
                handleAddMusic={() => {
                  addMusic(item.url);
                }}
              />
            )}
            keyExtractor={(item) => item.url}
          />
        )
      ) : (
        <Library />
      )}
    </View>
  );
}
