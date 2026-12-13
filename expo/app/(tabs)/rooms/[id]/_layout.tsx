import { RoomAdmissionRefusal } from "commons/socket.io-types";
import { Stack, router, useLocalSearchParams } from "expo-router";
import {
  ReactNode,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Socket } from "socket.io-client";

import Alert from "../../../../components/Alert";
import ErrorBoundary from "../../../../components/ErrorBoundary";
import RoomErrorBoundary from "../../../../components/ErrorComponent/RoomError";
import WebsocketError from "../../../../components/ErrorComponent/WebsocketError";
import HeaderBack from "../../../../components/HeaderBack";
import { useAsyncError } from "../../../../lib/AsyncError";
import SocketIo from "../../../../lib/socketio";
import useRoom from "../../../../lib/useRoom";
import { useUserProfile } from "../../../../lib/userProfile";

const WebSocketContext = createContext<Socket | null>(null);

/** Shown in error reports only: the room's error screen has its own copy. */
const refusalMessages: Record<
  Exclude<RoomAdmissionRefusal["reason"], "retry-later">,
  string
> = {
  "signed-out": "The server could not verify the session",
  "not-a-member": "Not a member of this room",
  "room-ended": "The room has ended",
};

const WebSocketProvider = ({
  children,
  roomId,
}: {
  children: ReactNode;
  roomId: string;
}) => {
  const [socketError, setSocketError] = useState<Error | null>(null);
  const throwError = useAsyncError();

  const user = useUserProfile();

  const room = useRoom(roomId);

  const canJoin = room?.is_active === true && !!user;
  // The manager keeps one socket per room, so this gives the same one back.
  // The server knows rooms by their lowercase id.
  const webSocket: Socket | null = useMemo(
    () =>
      canJoin
        ? SocketIo.getInstance().getSocket(`/room/${roomId.toLowerCase()}`)
        : null,
    [canJoin, roomId]
  );

  useEffect(() => {
    const socket = webSocket;
    if (!socket) return;
    let retry: ReturnType<typeof setTimeout> | undefined;

    // A refusal from the server is final, except when it asks to retry. Any
    // other error is the connection's, and socket.io retries on its own.
    const onConnectError = (error: Error) => {
      setSocketError(error);
      const refusal = (error as Error & { data?: RoomAdmissionRefusal }).data;
      if (!refusal) return;
      if (refusal.reason === "retry-later") {
        retry = setTimeout(
          () => socket.connect(),
          refusal.retryAfterSeconds * 1000
        );
        return;
      }
      throwError(new Error(refusalMessages[refusal.reason]));
    };
    const onRoomError = (error: string) => throwError(new Error(error));
    const onConnect = () => setSocketError(null);
    let ended = false;
    // socket.io never reconnects a socket the server dropped: without this,
    // the room would stay on screen, frozen.
    const onDisconnect = (reason: Socket.DisconnectReason) => {
      if (reason === "io server disconnect" && !ended) {
        throwError(new Error("The server closed the room's connection"));
      }
    };
    const onRoomEnd = () => {
      ended = true;
      Alert.alert(
        "Fermeture de la salle, redirection vers la liste des salles"
      );
      router.push("/rooms");
    };

    socket.on("connect_error", onConnectError);
    socket.on("room:error", onRoomError);
    socket.on("connect", onConnect);
    socket.on("room:end", onRoomEnd);
    socket.on("disconnect", onDisconnect);
    if (!socket.active) socket.connect();

    return () => {
      clearTimeout(retry);
      socket.off("connect_error", onConnectError);
      socket.off("room:error", onRoomError);
      socket.off("connect", onConnect);
      socket.off("room:end", onRoomEnd);
      socket.off("disconnect", onDisconnect);
      socket.disconnect();
    };
  }, [webSocket, throwError]);

  return (
    <WebSocketContext.Provider value={webSocket}>
      {socketError && <WebsocketError />}
      {children}
    </WebSocketContext.Provider>
  );
};

export const useWebSocket = () => {
  return useContext(WebSocketContext);
};

export default function RoomTabLayout() {
  const { id } = useLocalSearchParams<{ id: string }>();

  return (
    <ErrorBoundary fallback={<RoomErrorBoundary />}>
      <WebSocketProvider roomId={id}>
        <Stack>
          <Stack.Screen
            name="index"
            options={{ header: () => <HeaderBack /> }}
          />
          <Stack.Screen
            name="invite"
            options={{ presentation: "modal", title: "Menu d'invitation" }}
          />
          <Stack.Screen
            name="qrcode"
            options={{
              title: "Rejoindre la salle",
              presentation: "transparentModal",
            }}
          />
          <Stack.Screen name="add" options={{ title: "Ajouter une musique" }} />
          <Stack.Screen name="settings" options={{ title: "Paramètres" }} />
        </Stack>
      </WebSocketProvider>
    </ErrorBoundary>
  );
}
