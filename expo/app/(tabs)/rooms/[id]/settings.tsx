import { useLocalSearchParams } from "expo-router";
import { ScrollView, StyleSheet } from "react-native";

import RoomConfigurationParametersList from "../../../../components/RoomConfigurationParametersList";
import { View } from "../../../../components/Themed";

export default function RoomSettings() {
  const { id } = useLocalSearchParams<{ id: string }>();

  return (
    <ScrollView>
      <View style={styles.pageLayout}>
        <RoomConfigurationParametersList roomId={id} />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  pageLayout: {
    marginVertical: 16,
    alignSelf: "stretch",
    alignItems: "center",
    flex: 1,
  },
});
