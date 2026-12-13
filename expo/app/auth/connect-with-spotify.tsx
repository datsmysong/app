import { MusicNote } from "phosphor-react-native";

import Button from "../../components/ui/Button";
import { getSpotifyScopes } from "../../constants/Api";
import type { ProviderButtonProps } from "../../lib/providerMethods";

export default function ConnectWithSpotify({
  onPress,
  loading,
}: ProviderButtonProps) {
  return (
    <Button
      prependIcon={<MusicNote />}
      onPress={() =>
        onPress({ provider: "spotify", scopes: getSpotifyScopes() })
      }
      loading={loading}
      block
    >
      Rejoindre avec Spotify
    </Button>
  );
}
