import { PlayingJSONTrack } from "commons/backend-types";
import { Response } from "commons/socket.io-types";
import { randomUUID } from "expo-crypto";
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform, StyleSheet } from "react-native";
import {
  WebView,
  WebViewMessageEvent,
  WebViewNavigation,
} from "react-native-webview";

import { LocalPlayerRemote } from "../../lib/audioRemote";
import getSoundCloudWidgetHtml, {
  SOUNDCLOUD_WIDGET_ORIGIN,
} from "../../lib/soundcloud-widget-html";

type PlaybackState = Response<PlayingJSONTrack | null>;

// The widget page may load nothing but itself (about:blank) and the
// widget. Everything else is dropped rather than handed to the OS, which is
// what react-native-webview does with URLs outside `originWhitelist`.
const isWidgetNavigation = ({ url }: WebViewNavigation) => {
  if (url === "about:blank") return true;
  try {
    return new URL(url).origin === SOUNDCLOUD_WIDGET_ORIGIN;
  } catch {
    return false;
  }
};

const SoundCloudPlayer = forwardRef<LocalPlayerRemote>((_props, ref) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const webViewRef = useRef<React.ComponentRef<typeof WebView>>(null);
  const resolvePlaybackStateRef =
    useRef<(state: PlaybackState) => void>(undefined);

  const [channel] = useState(randomUUID);
  const html = useMemo(
    () =>
      getSoundCloudWidgetHtml({
        channel,
        appOrigin: Platform.OS === "web" ? window.location.origin : "",
      }),
    [channel]
  );

  const sendMessage = (message: { command: string; data?: object }) => {
    const data = JSON.stringify({ ...message, channel });
    if (Platform.OS === "web") {
      // The data: frame has an opaque origin, which no targetOrigin other
      // than "*" can match. The commands carry nothing private, and the frame
      // checks that they come from this window.
      iframeRef.current?.contentWindow?.postMessage(data, "*");
    } else {
      webViewRef.current?.postMessage(data);
    }
  };

  const handleBridgeMessage = useCallback(
    (data: unknown) => {
      if (typeof data !== "string") return;
      let message: { channel?: unknown; command?: unknown; data?: unknown };
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      if (message.channel !== channel) return;

      if (message.command === "currentMusic") {
        resolvePlaybackStateRef.current?.(message.data as PlaybackState);
        resolvePlaybackStateRef.current = undefined;
      }
    },
    [channel]
  );

  useEffect(() => {
    if (Platform.OS !== "web") return;

    const handleWindowMessage = (event: MessageEvent) => {
      // "null" is how an opaque origin serializes: the frame is still isolated.
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (event.origin !== "null") return;
      handleBridgeMessage(event.data);
    };

    window.addEventListener("message", handleWindowMessage);
    return () => window.removeEventListener("message", handleWindowMessage);
  }, [handleBridgeMessage]);

  useImperativeHandle(ref, () => ({
    playTrack,
    play,
    pause,
    setVolume,
    seekTo,
    getPlaybackState,
    getQueue: async () => {
      return { data: [], error: null };
    },
    next,
    previous,
  }));

  async function playTrack(url: string): Promise<Response<void>> {
    sendMessage({
      command: "playMusic",
      data: {
        options: {
          auto_play: true,
          show_artwork: false,
        },
        url,
      },
    });

    return { error: null, data: undefined };
  }

  async function play(): Promise<Response<void>> {
    sendMessage({ command: "play" });

    return { error: null, data: undefined };
  }

  async function pause(): Promise<Response<void>> {
    sendMessage({ command: "pause" });

    return { error: null, data: undefined };
  }

  async function setVolume(volume: number): Promise<Response<void>> {
    sendMessage({ command: "setVolume", data: { volume } });

    return { error: null, data: undefined };
  }

  async function seekTo(position: number): Promise<Response<void>> {
    sendMessage({ command: "seekTo", data: { position } });

    return { error: null, data: undefined };
  }

  async function getPlaybackState(): Promise<PlaybackState> {
    return new Promise<PlaybackState>((resolve) => {
      resolvePlaybackStateRef.current = resolve;
      sendMessage({ command: "fetchCurrent" });
    });
  }

  async function next(): Promise<Response<void>> {
    return { error: null, data: undefined };
  }

  async function previous(): Promise<Response<void>> {
    return { error: null, data: undefined };
  }

  return Platform.OS === "web" ? (
    <iframe
      ref={iframeRef}
      // A data: URL gives the frame an opaque origin, so SoundCloud's script
      // cannot reach the app's storage, cookies or DOM. A srcdoc frame would
      // share the app's origin, and a sandboxed one passes its flags down to
      // the widget, which then fails on document.cookie and never plays.
      src={`data:text/html;charset=utf-8,${encodeURIComponent(html)}`}
      allow="autoplay"
      style={styles.hidden}
    />
  ) : (
    <WebView
      javaScriptEnabled
      domStorageEnabled
      ref={webViewRef}
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={isWidgetNavigation}
      source={{ html }}
      onMessage={(event: WebViewMessageEvent) =>
        handleBridgeMessage(event.nativeEvent.data)
      }
    />
  );
});

export default SoundCloudPlayer;

const styles = StyleSheet.create({
  hidden: {
    display: "none",
    width: 320,
    height: 200,
  },
});
