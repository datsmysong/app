import type {
  PlayingJSONTrack,
  RoomJSON,
  RoomJSONTrack,
} from "commons/backend-types";
import type {
  ClientToServerEvents,
  QueueAddRefusal,
  QueueAddResult,
  Response,
  ServerToClientEvents,
} from "commons/socket.io-types";
import type { Socket } from "socket.io";
import { socketEventBudget, tokenBucket } from "../lib/security";
import type MusicPlatform from "../musicplatform/MusicPlatform";
import TrackFactory from "../musicplatform/TrackFactory";
import { QueueableRemote, type Remote } from "../musicplatform/remotes/Remote";
import { isIndex } from "./payloads";
import type { RoomCatalog } from "./roomCatalog";

/** Who a socket belongs to, set once the server has verified its handshake. */
export type RoomSocketData = { profileId: string; role: "host" | "member" };

export type TypedSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  RoomSocketData
>;

/** About 12 hours of music: enough for a party, and `queue:update` stays small. */
export const MAX_QUEUE_LENGTH = 200;

/** About 30 hours of music: the oldest tracks played are forgotten beyond it. */
export const MAX_HISTORY_LENGTH = 500;

/** Enough for two devices and a reconnect; the oldest connection makes room. */
export const MAX_SOCKETS_PER_PROFILE = 5;

/** Index of the playing track in `queue:voteSkip`. */
export const PLAYING_TRACK = -1;

export type VoteOutcome =
  | "ignored"
  | "withdrawn"
  | "counted"
  | "skipped-playing-track"
  | "skipped-queued-track";

const refuse = (reason: QueueAddRefusal): QueueAddResult => ({
  added: false,
  reason,
});

/**
 * A room playing now. It lives in this process from the first member's
 * connection until the host ends it, and talks to the sockets it holds.
 */
export default class Room {
  private readonly queue: RoomJSONTrack[] = [];
  /** The tracks the player accepted, in play order. */
  private readonly history: RoomJSONTrack[] = [];
  /** In connection order. */
  private readonly sockets = new Map<string, TypedSocket>();
  /**
   * Each member's event budget, shared by all their sockets so that opening
   * more of them buys nothing. Kept until the room ends, so leaving and coming
   * back does not refill it.
   */
  private readonly budgets = new Map<string, ReturnType<typeof tokenBucket>>();
  private readonly trackFactory = new TrackFactory();
  private remote!: Remote;
  private votesToSkipPlayingTrack = new Set<string>();
  private playbackState: PlayingJSONTrack | null = null;
  private previousPlaybackState: PlayingJSONTrack | null = null;
  /** The last track the player refused when the queue moved on to it. */
  private refusedOnce: RoomJSONTrack | null = null;

  private constructor(
    readonly id: string,
    private readonly platform: MusicPlatform,
    private readonly catalog: RoomCatalog
  ) {
    this.trackFactory.register(platform);
  }

  static async open(
    id: string,
    platform: MusicPlatform,
    catalog: RoomCatalog
  ): Promise<Response<Room>> {
    const room = new Room(id, platform, catalog);
    const { data: remote, error } = await platform.getRemote(room, platform);
    if (error !== null) return { data: null, error };
    room.remote = remote;
    return { data: room, error: null };
  }

  /**
   * Adds a verified socket; it leaves the room when it disconnects. A member
   * already at `MAX_SOCKETS_PER_PROFILE` loses their oldest one.
   */
  attach(socket: TypedSocket) {
    const own = this.socketsOf(socket.data.profileId);
    const excess = Math.max(0, own.length + 1 - MAX_SOCKETS_PER_PROFILE);
    for (const oldest of own.slice(0, excess)) {
      oldest.emit("room:error", "This room is open on too many of your devices");
      oldest.disconnect();
    }
    this.sockets.set(socket.id, socket);
    socket.once("disconnect", () => this.sockets.delete(socket.id));
  }

  /** In connection order. */
  private socketsOf(profileId: string) {
    return [...this.sockets.values()].filter(
      (socket) => socket.data.profileId === profileId
    );
  }

  /** Drops the sockets of a member who left the room. */
  dropMember(profileId: string) {
    for (const socket of this.socketsOf(profileId)) {
      socket.emit("room:error", "You are no longer in this room");
      socket.disconnect();
    }
  }

  /** How many more events `profileId` may send, across all their sockets. */
  budgetFor(profileId: string) {
    let budget = this.budgets.get(profileId);
    if (!budget) {
      budget = tokenBucket(socketEventBudget);
      this.budgets.set(profileId, budget);
    }
    return budget;
  }

  /**
   * The socket whose player the room drives: the host's latest connection, so
   * a host who reconnects or opens a second device takes over. When it
   * leaves, the host's previous connection still open takes over again.
   */
  getHostSocket(): TypedSocket | null {
    let host: TypedSocket | null = null;
    for (const socket of this.sockets.values()) {
      if (socket.data.role === "host") host = socket;
    }
    return host;
  }

  /** Tells every socket the room has ended, then drops them. */
  end() {
    for (const socket of [...this.sockets.values()]) {
      socket.emit("room:end");
      socket.disconnect();
    }
  }

  broadcastQueue() {
    const room = this.toJSON();
    for (const socket of this.sockets.values()) socket.emit("queue:update", room);
  }

  broadcastPlaybackState(state: Response<PlayingJSONTrack | null>) {
    for (const socket of this.sockets.values()) {
      socket.emit("player:updatePlaybackState", state);
    }
  }

  toJSON(): RoomJSON {
    return {
      currentActiveRoom: this.id,
      queue: this.getQueue(),
      currentlyPlaying: null,
      voteSkipActualTrack: [...this.votesToSkipPlayingTrack],
    };
  }

  /**
   * Queues a track for `profileId`, within the room's rules, and plays it
   * right away when nothing else is playing or queued.
   */
  async add(rawUrl: string, profileId: string): Promise<QueueAddResult> {
    if (this.queue.length >= MAX_QUEUE_LENGTH) return refuse("queue-full");
    const settings = await this.catalog.liveRoom(this.id);
    if (!settings) return refuse("unavailable");
    const { rules } = settings;
    const queuedBy = () =>
      this.queue.filter((track) => track.addedBy === profileId).length;
    if (queuedBy() >= rules.maxMusicPerUser) return refuse("too-many-tracks");

    const track = await this.trackFactory.fromUrl(rawUrl)?.toJSON();
    if (!track) return refuse("not-a-track");
    if (track.duration > rules.maxMusicDuration * 1000) return refuse("too-long");

    // Other tracks may have been queued while the track was looked up.
    if (this.queue.some((queued) => queued.url === track.url))
      return refuse("already-queued");
    if (this.queue.length >= MAX_QUEUE_LENGTH) return refuse("queue-full");
    if (queuedBy() >= rules.maxMusicPerUser) return refuse("too-many-tracks");

    const entry: RoomJSONTrack = { ...track, addedBy: profileId, votes: [] };
    this.queue.push(entry);
    this.broadcastQueue();
    await this.startPlayingIfIdle(entry);
    return { added: true };
  }

  /**
   * Whether a playback state request proves nothing plays. Spotify reports an
   * idle player as an error; the host's own player only fails when it could
   * not answer, which says nothing about what plays.
   */
  provesIdle(state: Response<PlayingJSONTrack | null>) {
    if (state.data !== null) return false;
    return state.error === null || !this.platform.isClientSide();
  }

  private async startPlayingIfIdle(entry: RoomJSONTrack) {
    if (this.queue.length !== 1) return;
    const state = await this.remote.getPlaybackState();
    if (this.queue[0] !== entry) return;

    if (this.provesIdle(state)) {
      // Out of the queue first, so that nothing else hands it to the player.
      this.takeNext();
      const response = await this.play(entry);
      if (response.error) {
        // The player did not take it: it waits in the queue for its turn,
        // and the same track cannot be added again meanwhile.
        this.putBack(entry);
        return;
      }
      await this.updatePlaybackState();
      return;
    }
    // A queueable remote only ever holds the next track, so that the others
    // can still be voted out of the room's queue.
    if (state.data !== null && this.remote instanceof QueueableRemote) {
      await this.remote.addToQueue(entry.url);
    }
  }

  /** The queued track at `index`, or null when there is none. */
  trackAt(index: unknown): RoomJSONTrack | null {
    return isIndex(index, this.queue.length) ? this.queue[index] : null;
  }

  /** The queued track a link points to, or null when there is none. */
  async trackWithLink(rawUrl: string): Promise<RoomJSONTrack | null> {
    const queued = this.queue.find((track) => track.url === rawUrl);
    if (queued) return queued;
    const found = await this.trackFactory.fromUrl(rawUrl)?.toJSON();
    return this.queue.find((track) => track.url === found?.url) ?? null;
  }

  /**
   * Removes a track found with `trackAt` or `trackWithLink`, wherever the
   * queue has moved it since. The host may remove any track; a member, the
   * ones they added.
   */
  remove(track: RoomJSONTrack, requester: RoomSocketData) {
    if (requester.role !== "host" && track.addedBy !== requester.profileId)
      return false;
    const index = this.queue.indexOf(track);
    if (index === -1) return false;
    this.queue.splice(index, 1);
    return true;
  }

  /**
   * Toggles `profileId`'s vote to skip the playing track (`PLAYING_TRACK`) or
   * a queued one, and skips it once enough of the room has voted.
   */
  async toggleVoteSkip(index: number, profileId: string): Promise<VoteOutcome> {
    if (index !== PLAYING_TRACK && !isIndex(index, this.queue.length))
      return "ignored";
    if (index === PLAYING_TRACK) {
      if (this.votesToSkipPlayingTrack.delete(profileId)) return "withdrawn";
      this.votesToSkipPlayingTrack.add(profileId);
      const enough = await this.hasEnoughVotes(this.votesToSkipPlayingTrack.size);
      // Another vote may have skipped the track, and cleared the votes, while
      // the rules were read.
      if (!enough || !this.votesToSkipPlayingTrack.has(profileId)) return "counted";
      this.votesToSkipPlayingTrack.clear();
      // A client-side player has no queue of its own to skip to.
      if (this.platform.isClientSide()) await this.skip();
      else await this.remote.next();
      await this.updatePlaybackState();
      return "skipped-playing-track";
    }

    const track = this.queue[index];
    if (track.votes.includes(profileId)) {
      track.votes = track.votes.filter((voter) => voter !== profileId);
      return "withdrawn";
    }
    track.votes.push(profileId);
    if (!(await this.hasEnoughVotes(track.votes.length))) return "counted";
    // The queue may have changed while the rules were read.
    const current = this.queue.indexOf(track);
    if (current === -1) return "counted";
    this.queue.splice(current, 1);
    return "skipped-queued-track";
  }

  private async hasEnoughVotes(votes: number) {
    const settings = await this.catalog.liveRoom(this.id);
    if (!settings?.rules.voteSkipping) return false;
    const members = await this.catalog.memberCount(this.id);
    if (members === 0) return false;
    return (votes / members) * 100 >= settings.rules.voteSkippingPercentage;
  }

  /** Plays the next queued track, or asks the remote for its own next one. */
  async skip(): Promise<Response<void>> {
    const nextTrack = this.takeNext();
    if (!nextTrack) return { data: null, error: "No track to skip to" };
    if (this.platform.isClientSide()) return this.play(nextTrack);
    // A queueable remote already holds the next track in its own queue.
    const response = await this.remote.next();
    if (!response.error) this.recordPlayed(nextTrack);
    return response;
  }

  /** Takes the next track out of the queue and hands it to the player. */
  async playNext(): Promise<Response<void>> {
    const nextTrack = this.takeNext();
    if (!nextTrack) return { data: null, error: "No track to play" };
    const response = await this.play(nextTrack);
    if (!response.error) {
      this.refusedOnce = null;
      return response;
    }
    // A player that could not answer gets a second chance; a track refused
    // twice in a row is one it cannot play, and would block the queue.
    if (this.refusedOnce === nextTrack) {
      this.refusedOnce = null;
    } else {
      this.refusedOnce = nextTrack;
      this.putBack(nextTrack);
    }
    return response;
  }

  /** Hands a track to the player, and records it as played once it took it. */
  private async play(track: RoomJSONTrack): Promise<Response<void>> {
    const response = await this.remote.playTrack(track.url);
    if (!response.error) this.recordPlayed(track);
    return response;
  }

  /** Puts a track the player refused back at the head of the queue. */
  private putBack(track: RoomJSONTrack) {
    if (this.queue.length >= MAX_QUEUE_LENGTH) return;
    if (this.queue.some((queued) => queued.url === track.url)) return;
    this.queue.unshift(track);
    this.broadcastQueue();
  }

  /** Records a track the player took; the oldest ones go beyond the limit. */
  recordPlayed(track: RoomJSONTrack) {
    this.history.push(track);
    if (this.history.length > MAX_HISTORY_LENGTH) this.history.shift();
  }

  getQueue(): RoomJSONTrack[] {
    return [...this.queue];
  }

  size(): number {
    return this.queue.length;
  }

  getRemote(): Remote {
    return this.remote;
  }

  getStreamingService(): MusicPlatform {
    return this.platform;
  }

  getHistory(): RoomJSONTrack[] {
    return [...this.history];
  }

  /**
   * Another track clears the votes to skip the one before. Votes cast before
   * the server first learned what plays are kept: they were for that track.
   */
  setPlaybackState(newPlaybackState: PlayingJSONTrack | null) {
    if (
      this.playbackState !== null &&
      newPlaybackState?.url !== this.playbackState.url
    ) {
      this.votesToSkipPlayingTrack.clear();
    }
    this.previousPlaybackState = this.playbackState;
    this.playbackState = newPlaybackState;
  }

  getPlaybackState(): PlayingJSONTrack | null {
    return this.playbackState;
  }

  getPreviousPlaybackState(): PlayingJSONTrack | null {
    return this.previousPlaybackState;
  }

  /** Takes the next track out of the queue, without recording it as played. */
  takeNext() {
    const next = this.queue.shift();
    this.broadcastQueue();
    return next;
  }

  async updatePlaybackState() {
    const playbackState = await this.remote.getPlaybackState();
    if (playbackState.data === null) return;

    this.setPlaybackState(playbackState.data);
    this.broadcastPlaybackState(playbackState);
  }
}
