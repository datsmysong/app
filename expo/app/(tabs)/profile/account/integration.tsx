import { BoundService, StreamingService } from "commons/database-types-utils";
import { Image } from "expo-image";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { ScrollView, StyleSheet } from "react-native";

import Alert from "../../../../components/Alert";
import { View } from "../../../../components/Themed";
import Warning from "../../../../components/Warning";
import Button from "../../../../components/ui/Button";
import Chip from "../../../../components/ui/Chip";
import { Subtitle } from "../../../../components/ui/typography/Paragraphs";
import { H2 } from "../../../../components/ui/typography/Titles";
import { useAsyncError } from "../../../../lib/AsyncError";
import { apiFetch } from "../../../../lib/api";
import { bindServiceToAccount } from "../../../../lib/providerMethods";
import {
  asUnfinished,
  linkMessages,
  type Unfinished,
} from "../../../../lib/unfinished";

type BoundServiceId = Pick<BoundService, "service_id">;

const StreamingServiceChips = ({ service }: { service: StreamingService }) => {
  return (
    <View style={styles.tags}>
      <Chip
        backgroundColor={service.playback_available ? "#D2F9E0" : "#F9D2D2"}
        textColor={service.playback_available ? "#13863C" : "#D71E1E"}
      >
        Lecture des musiques
      </Chip>
      <Chip
        backgroundColor={service.playlists_available ? "#D2F9E0" : "#F9D2D2"}
        textColor={service.playlists_available ? "#13863C" : "#D71E1E"}
      >
        Gestion des playlists
      </Chip>
      <Chip
        backgroundColor={service.likes_available ? "#D2F9E0" : "#F9D2D2"}
        textColor={service.likes_available ? "#13863C" : "#D71E1E"}
      >
        Gestion des titres aimés
      </Chip>
    </View>
  );
};

export default function ProfileIntegration() {
  const [servicesData, setServicesData] = useState([] as StreamingService[]);
  const [boundServices, setBoundServices] = useState([] as BoundServiceId[]); // To know which services are bound to the currrent user
  const throwError = useAsyncError();
  // A web link that could not finish comes back here with its reason.
  const [unfinished, setUnfinished] = useState<Unfinished | null>(
    asUnfinished(useLocalSearchParams().link_error)
  );

  useEffect(() => {
    const fetchStreamingServicesData = async () => {
      const services = await apiFetch("/streaming-services");
      if (!services.ok) {
        Alert.alert(
          "Erreur serveur, revenez plus tard ou contactez un administrateur"
        );
        return;
      }
      const data = await services.json();
      setServicesData(data);
    };

    fetchStreamingServicesData().catch(throwError);

    const fetchBoundServices = async () => {
      const responseBoundServices = await apiFetch("/user/bound");
      if (!responseBoundServices.ok) {
        throw new Error(
          "Impossible de récupérer les services liés à votre compte"
        );
      }
      const dataBoundServices = await responseBoundServices.json();

      setBoundServices(dataBoundServices);
    };

    fetchBoundServices().catch(throwError);
  }, []);

  const getServiceIds = (boundServices: BoundServiceId[]) => {
    const serviceIds = [];
    for (const [, value] of Object.entries(boundServices)) {
      if (value) {
        serviceIds.push(value.service_id);
      }
    }
    return serviceIds;
  };

  const serviceIds = getServiceIds(boundServices);

  const isBound = (serviceId: string) => {
    return serviceIds.includes(serviceId);
  };

  const unbindService = (serviceId: string) => {
    apiFetch("/streaming-service/" + serviceId, { method: "DELETE" })
      .then((resUnbound) => {
        if (!resUnbound.ok) {
          Alert.alert(
            "Erreur lors de la déconnexion du service, veuillez réessayer plus tard"
          );
        } else {
          Alert.alert("Service déconnecté avec succès");
          router.replace("/profile");
        }
      })
      .catch((error) => {
        Alert.alert(error);
      });
  };

  const bindService = async (serviceName: string) => {
    setUnfinished(null);
    setUnfinished(await bindServiceToAccount(serviceName));
  };

  return (
    <ScrollView contentContainerStyle={styles.page}>
      {unfinished && (
        <View style={styles.message}>
          <Warning
            variant={unfinished === "cancelled" ? "warning" : "error"}
            label={linkMessages[unfinished]}
          />
        </View>
      )}
      {servicesData &&
        servicesData.map((service: StreamingService) => {
          return (
            <View key={service.service_id} style={styles.layout}>
              <View style={{ gap: 10 }}>
                <View style={styles.info}>
                  <Image
                    contentFit="contain"
                    source={service.image_url}
                    alt={service.service_name}
                    style={styles.image}
                  />
                  <View style={styles.details}>
                    <H2>{service.service_name}</H2>
                    <Subtitle>{service.description}</Subtitle>
                  </View>
                </View>
              </View>
              <StreamingServiceChips service={service} />
              {isBound(service.service_id) ? (
                <Button
                  onPress={() => unbindService(service.service_id)}
                  type="outline"
                  color="danger"
                  block
                >
                  Déconnecter
                </Button>
              ) : (
                <Button
                  onPress={() => bindService(service.service_name)}
                  type="filled"
                  color="primary"
                  block
                >
                  Lier mon compte
                </Button>
              )}
            </View>
          );
        })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: {
    display: "flex",
    width: "100%",
    paddingVertical: 32,
    paddingHorizontal: 18,
    flexDirection: "column",
    alignItems: "center",
    gap: 24,
  },

  message: {
    width: "100%",
    maxWidth: 500,
  },

  image: {
    display: "flex",
    width: 73,
    height: 73,
    justifyContent: "flex-start",
    alignItems: "flex-start",
  },

  layout: {
    display: "flex",
    maxWidth: 500,
    padding: 20,
    flexDirection: "column",
    gap: 24,
    borderRadius: 24,
    backgroundColor: "#fff",
  },

  info: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "flex-start",
    flexDirection: "row",
    gap: 12,
    alignSelf: "stretch",
  },

  details: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    alignItems: "flex-start",
    gap: 8,
    flex: 1,
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: 0,
    alignSelf: "stretch",
  },

  tags: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
});
