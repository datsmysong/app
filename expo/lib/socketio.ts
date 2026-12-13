import {
  ClientToServerEvents,
  RoomHandshake,
  ServerToClientEvents,
} from "commons/socket.io-types";
import { Manager, Socket } from "socket.io-client";

import { getApiUrl } from "./apiUrl";
import { supabase } from "./supabase";

export type RoomSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

/**
 * Sends the signed-in user's access token, read anew on every connection, so
 * that reconnecting after the session refreshed sends the new token. Without
 * a session it sends none, and the server refuses the socket.
 */
function sendAccessToken(send: (auth: RoomHandshake | object) => void) {
  supabase.auth.getSession().then(
    ({ data }) =>
      send(data.session ? { token: data.session.access_token } : {}),
    () => send({})
  );
}

export default class SocketIo {
  private static singleton: SocketIo;
  private readonly iomanager: Manager<
    ServerToClientEvents,
    ClientToServerEvents
  >;

  private constructor() {
    // Sockets connect when the room screen has listened for their errors.
    this.iomanager = new Manager<ServerToClientEvents, ClientToServerEvents>(
      new URL(getApiUrl()),
      { autoConnect: false }
    );
  }

  static getInstance(): SocketIo {
    if (this.singleton === undefined) {
      this.singleton = new SocketIo();
    }
    return this.singleton;
  }

  /** The room's socket, shared by every screen of the room. */
  getSocket(namespace: string): RoomSocket {
    return this.iomanager.socket(namespace, { auth: sendAccessToken });
  }
}
