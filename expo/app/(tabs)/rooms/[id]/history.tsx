import { useLocalSearchParams } from "expo-router";

import RoomHistory from "../../../../components/RoomHistory";
import { View } from "../../../../components/Themed";

export default function History() {
  const { id } = useLocalSearchParams<{ id: string }>();

  return (
    <View>
      <RoomHistory roomId={id} />
    </View>
  );
}
