import { JSONTrack } from "commons/backend-types";
import { Plus } from "phosphor-react-native";
import { ActivityIndicator, Pressable, StyleSheet } from "react-native";

import MinimalistTrackItem from "./MinimalistTrackItem";

export default function SearchedTrackItem({
  track,
  handleAddMusic,
  adding = false,
}: {
  track: JSONTrack;
  handleAddMusic: () => void;
  /** While the room adds this track. */
  adding?: boolean;
}) {
  return (
    <Pressable
      onPress={handleAddMusic}
      disabled={adding}
      accessibilityState={{ busy: adding }}
    >
      <MinimalistTrackItem
        title={track.title}
        artistsName={track.artistsName}
        imgUrl={track.imgUrl}
      >
        {adding ? (
          <ActivityIndicator style={itemStyles.icon} />
        ) : (
          <Plus style={itemStyles.icon} />
        )}
      </MinimalistTrackItem>
    </Pressable>
  );
}

const itemStyles = StyleSheet.create({
  icon: {
    width: 24,
    height: 24,
    fontSize: 24,
    textAlign: "center",
  },
});
