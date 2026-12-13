/**
 * The page that hosts SoundCloud's widget: in a data: URL iframe on web, in a
 * WebView on native. It relays the app's commands to the widget and answers
 * playback-state requests.
 *
 * The data: frame inherits the app's CSP, so the script is static to keep its
 * hash in `public/_headers` valid: per-instance values travel as attributes of
 * the root element. Run `npm run check:csp` after changing the script.
 */

export const SOUNDCLOUD_WIDGET_ORIGIN = "https://w.soundcloud.com";

export const SOUNDCLOUD_BRIDGE_SCRIPT = `
(function () {
  var root = document.documentElement;
  var channel = root.getAttribute("data-channel");
  var appOrigin = root.getAttribute("data-app-origin");
  var widget = SC.Widget(document.getElementById("widget"));

  function isNative() {
    return typeof window.ReactNativeWebView !== "undefined";
  }

  // Web: only the app's window, at the app's origin. Native: only the
  // WebView's postMessage, which has no source; the widget's own messages
  // to api.js come from its iframe and are ignored here.
  function isFromApp(event) {
    if (isNative()) return event.source === null;
    return event.source === window.parent && event.origin === appOrigin;
  }

  function reply(message) {
    message.channel = channel;
    var data = JSON.stringify(message);
    if (isNative()) window.ReactNativeWebView.postMessage(data);
    else window.parent.postMessage(data, appOrigin);
  }

  function isSoundCloudUrl(value) {
    try {
      var url = new URL(value);
      return (
        url.protocol === "https:" &&
        (url.hostname === "soundcloud.com" ||
          url.hostname.endsWith(".soundcloud.com"))
      );
    } catch (error) {
      return false;
    }
  }

  function call(method) {
    return new Promise(function (resolve) {
      widget[method](resolve);
    });
  }

  async function currentMusic() {
    var isPaused = await call("isPaused");
    var position = await call("getPosition");
    var sound = await call("getCurrentSound");
    if (!sound) return null;

    var metadata = sound.publisher_metadata || {};
    var title = metadata.release_title;
    var artistsName = metadata.artist;
    var albumName = metadata.album_title;
    if (title === undefined) {
      title = sound.title.split(" - ")[1];
      artistsName = sound.title.split(" - ")[0];
      albumName = sound.title;
    }
    var artworkUrl = sound.artwork_url || "https://unsplash.it/128/128";

    return {
      url: sound.permalink_url,
      title: title,
      duration: sound.duration,
      artistsName: artistsName,
      albumName: albumName,
      imgUrl: artworkUrl.replace("large", "t500x500"),
      currentTime: position,
      isPlaying: !isPaused,
    };
  }

  async function onMessage(event) {
    if (!isFromApp(event) || typeof event.data !== "string") return;
    var message;
    try {
      message = JSON.parse(event.data);
    } catch (error) {
      return;
    }
    if (!message || message.channel !== channel) return;
    var data = message.data || {};

    switch (message.command) {
      case "playMusic":
        if (isSoundCloudUrl(data.url)) widget.load(data.url, data.options);
        break;
      case "play":
        widget.play();
        break;
      case "pause":
        widget.pause();
        break;
      case "setVolume":
        if (typeof data.volume === "number") widget.setVolume(data.volume);
        break;
      case "seekTo":
        if (typeof data.position === "number") widget.seekTo(data.position);
        break;
      case "fetchCurrent":
        reply({
          command: "currentMusic",
          data: { data: await currentMusic(), error: null },
        });
        break;
    }
  }

  window.addEventListener("message", onMessage);
  // react-native-webview dispatches on document on Android, on window on iOS.
  document.addEventListener("message", onMessage);
})();
`;

const escapeAttribute = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export default function getSoundCloudWidgetHtml({
  channel,
  appOrigin,
}: {
  /** A random token every message carries, both ways. */
  channel: string;
  /** The app's origin on web, the only one the bridge talks to; empty on native. */
  appOrigin: string;
}) {
  return `<!DOCTYPE html>
<html data-channel="${escapeAttribute(channel)}" data-app-origin="${escapeAttribute(appOrigin)}">
<head>
  <script src="${SOUNDCLOUD_WIDGET_ORIGIN}/player/api.js"></script>
</head>
<body>
  <iframe id="widget" src="${SOUNDCLOUD_WIDGET_ORIGIN}/player/?url=https://api.soundcloud.com/" scrolling="no" allow="autoplay"></iframe>
  <script>${SOUNDCLOUD_BRIDGE_SCRIPT}</script>
</body>
</html>`;
}
