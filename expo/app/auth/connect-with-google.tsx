import { GoogleLogo } from "phosphor-react-native";

import Button from "../../components/ui/Button";
import type { ProviderButtonProps } from "../../lib/providerMethods";

export default function ConnectWithGoogle({
  onPress,
  loading,
}: ProviderButtonProps) {
  // TODO : Native Google Sign In
  return (
    <Button
      prependIcon={<GoogleLogo />}
      type="outline"
      onPress={() => onPress({ provider: "google" })}
      loading={loading}
      block
    >
      Rejoindre avec Google
    </Button>
  );
}
