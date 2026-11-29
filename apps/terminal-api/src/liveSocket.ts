// The indexer's live source, held only while someone watches (docs/spec/pipescope-architecture.md,
// Indexer, "Live source"; PIPESCOPE-27, PIPESCOPE-28). One `logsSubscribe` socket on the watched
// programs, open only while a live room has a viewer and closed SOCKET_CLOSE_AFTER_LAST_VIEWER_MS
// after the last one leaves, because an outbound socket cannot hibernate and keeps the Durable
// Object billed. While it is open, an alarm every SOCKET_REOPEN_ALARM_MS reopens it if it dropped
// and asks each room whether its viewers are still there; each time it opens, a reconciliation runs
// at once, so nothing between the last cron run and the socket is missed. A try that fails before
// the RPC confirms the subscription (refused, say) makes the next wait twice as long, up to
// SOCKET_REOPEN_BACKOFF_MAX_MS; and a socket that drops once no room has a viewer is not reopened
// for no one (#214). Every SOCKET_KEEPALIVE_MS it asks the RPC something, so the RPC never closes it
// as idle, and one from which no message, the answer or any other, has come by the next alarm is taken for dead and reopened at once,
// since an RPC's close need not reach the object (#252). It is held at most SOCKET_HOURS_PER_DAY hours in a UTC day, whoever watches,
// then stays closed until the next day, when the alarm opens it again for the viewers still there;
// meanwhile the pages update from the every-minute reconciliation (PIPESCOPE-169).
//
// Kept apart from the `Indexer` Durable Object (./indexer), which gives it its storage, its alarm and
// the RPC's socket, so it runs and is tested in Node.
import { SOCKET_CLOSE_AFTER_LAST_VIEWER_MS, SOCKET_HOURS_PER_DAY, SOCKET_KEEPALIVE_MS, SOCKET_REOPEN_ALARM_MS, SOCKET_REOPEN_BACKOFF_MAX_MS } from "./config";

const DAY_MS = 24 * 3_600_000;
const CAP_MS = SOCKET_HOURS_PER_DAY * 3_600_000;
/** Why the socket closed when its day's hours were used. */
const CAPPED = `used its ${SOCKET_HOURS_PER_DAY} hours for the day`;

/** What storage keeps, so a restarted indexer carries on, and so anyone can read when the socket last opened or closed. */
export type LiveSocketState = {
  /** The live rooms with a viewer, by name ("feed", "market:<address>"). */
  rooms: string[];
  /** When the socket closes, once no room has a viewer. */
  closesAt: number | null;
  /** Whether the socket is open, and since when, and why it last changed. */
  socket: { open: boolean; at: number; reason: string };
  /**
   * After tries in a row that failed before the RPC confirmed the subscription: how many, and when
   * the socket may be tried again. Kept in storage, since the object is evicted while it waits with
   * no socket open; absent when it may be tried at once (and in what older code stored).
   */
  retry?: { failures: number; at: number };
  /**
   * How long the socket has been open in the UTC day `day` (days since the epoch), counted up to
   * `since` while it is open (PIPESCOPE-169); absent before it first opened (and in older code's state).
   */
  usage?: { day: number; ms: number; since: number | null };
};

export type LiveSocketDeps = {
  now: () => number;
  load: () => Promise<LiveSocketState | undefined>;
  save: (state: LiveSocketState) => Promise<void>;
  setAlarm: (at: number) => Promise<void>;
  clearAlarm: () => Promise<void>;
  /** The programs to subscribe to. */
  accounts: () => string[];
  /**
   * Opens a socket subscribed to `accounts`; it reports each successful transaction, says once the
   * RPC has confirmed every subscription or refused one (closing it), says when it drops, sends a
   * keepalive when asked, and says whenever a message comes, the keepalive's answer or any other.
   */
  connect: (
    accounts: string[],
    on: { transaction: (signature: string) => void; subscribed: () => void; refused: (error: string) => void; dropped: () => void; answered: () => void },
  ) => Promise<Connection>;
  reconcile: () => Promise<void>;
  /** Transactions the socket reported, to be fetched and indexed. */
  transactions: (signatures: string[]) => void;
  /** How many browsers a room holds now. */
  viewersIn: (room: string) => Promise<number>;
  log: (line: string) => void;
};

/** An open socket: closed by `close`, which never throws, even for a socket the runtime already closed, and asked something by `keepAlive`. */
export type Connection = { close: () => void; keepAlive: () => void };

/** `GET /v1/indexer`'s `live`: the socket and the rooms keeping it open. */
export type LiveStatus = { open: boolean; rooms: string[]; closesAt: number | null; changedAt: number | null; reason: string | null; openTodayMs: number };

const describe = (e: unknown) => (e instanceof Error ? e.message : String(e));
const minutes = (ms: number) => `${ms / 60_000} minute${ms === 60_000 ? "" : "s"}`;

export class LiveSocket {
  private state: LiveSocketState | null = null;
  private socket: Connection | null = null;
  private opening: Promise<void> | null = null;
  /** Whether the RPC has confirmed the open socket's subscriptions. */
  private confirmed = false;
  /** When the open socket last sent a keepalive (or opened), and since when its last keepalive waits for an answer. */
  private keptAliveAt = 0;
  private unansweredSince: number | null = null;

  constructor(private readonly deps: LiveSocketDeps) {}

  private async loaded(): Promise<LiveSocketState> {
    if (!this.state) {
      this.state = (await this.deps.load()) ?? { rooms: [], closesAt: null, socket: { open: false, at: 0, reason: "never opened" } };
      // A socket an earlier instance held is gone (a deploy resets the object): its time is counted up to now, erring long.
      if (this.state.usage?.since != null) this.stopCounting();
    }
    return this.state;
  }

  /** Brings the day's count of open time up to now, starting a new count when the UTC day has changed. */
  private tally(): { day: number; ms: number; since: number | null } {
    const now = this.deps.now();
    const day = Math.floor(now / DAY_MS);
    const usage = (this.state!.usage ??= { day, ms: 0, since: null });
    if (usage.day !== day) {
      usage.ms = usage.since === null ? 0 : now - Math.max(usage.since, day * DAY_MS);
      usage.day = day;
    } else if (usage.since !== null) usage.ms += now - usage.since;
    if (usage.since !== null) usage.since = now;
    return usage;
  }

  private startCounting() {
    this.tally().since = this.deps.now();
  }

  private stopCounting() {
    this.tally().since = null;
  }

  /** Whether the socket has been open its SOCKET_HOURS_PER_DAY hours today. */
  private spent(): boolean {
    return this.tally().ms >= CAP_MS;
  }

  /** The start of the next UTC day, when the day's hours are new. */
  private tomorrow(): number {
    return (Math.floor(this.deps.now() / DAY_MS) + 1) * DAY_MS;
  }

  private async save() {
    await this.deps.save(this.state!);
  }

  /**
   * The next alarm: the reopen cadence, or after a failed try the time it may be tried again, or the
   * close if that comes first. Its alarm is set before anything else, so a caller that does not wait
   * for it still has it set.
   */
  private schedule(): Promise<void> {
    const retry = this.state!.retry;
    let next = !this.socket && retry ? retry.at : this.deps.now() + SOCKET_REOPEN_ALARM_MS;
    if (!this.socket && this.spent()) next = Math.max(next, this.tomorrow());
    return this.deps.setAlarm(Math.min(next, this.state!.closesAt ?? Infinity));
  }

  /** Whether a closed socket may be opened now: no failed try is waiting out its wait, and the day's hours are not used. */
  private mayTry(): boolean {
    const retry = this.state!.retry;
    return (!retry || this.deps.now() >= retry.at) && !this.spent();
  }

  /** A try failed before the RPC confirmed the subscription: the next waits twice as long as the last, from the alarm's cadence. */
  private failedTry(): number {
    const failures = (this.state!.retry?.failures ?? 0) + 1;
    const wait = Math.min(SOCKET_REOPEN_ALARM_MS * 2 ** (failures - 1), SOCKET_REOPEN_BACKOFF_MAX_MS);
    this.state!.retry = { failures, at: this.deps.now() + wait };
    return wait;
  }

  private forgetFailures() {
    delete this.state!.retry;
  }

  /**
   * A viewer arrived in a room: the socket opens, or stays open past a pending close. A room says so
   * for each viewer, so the alarm is set only when this changes what it is for, and many viewers
   * arriving never put it off; nor do they try a failing socket ahead of its wait.
   */
  async arrived(room: string): Promise<void> {
    const state = await this.loaded();
    const closing = state.closesAt !== null;
    const known = state.rooms.includes(room);
    if (!known) state.rooms = [...state.rooms, room].sort();
    state.closesAt = null;
    if (!known || closing) await this.save();
    if (!this.socket && this.mayTry()) {
      await this.open(`a viewer in ${room}`);
      await this.schedule();
    } else if (closing || (!this.socket && this.spent())) await this.schedule();
  }

  /** A room's last viewer left: once no room has one, the socket closes after the grace. */
  async left(room: string): Promise<void> {
    const state = await this.loaded();
    state.rooms = state.rooms.filter((r) => r !== room);
    this.countDown();
    await this.save();
    await this.schedule();
  }

  private countDown() {
    const state = this.state!;
    if (!state.rooms.length && state.closesAt === null) state.closesAt = this.deps.now() + SOCKET_CLOSE_AFTER_LAST_VIEWER_MS;
  }

  /**
   * The alarm: drops rooms whose viewers have gone; closes the socket when its time has come, or at
   * once when it dropped with no viewer left to reopen it for; else reopens it if it dropped.
   */
  async alarm(): Promise<void> {
    const state = await this.loaded();
    const still = await Promise.all(state.rooms.map(async (room) => ((await this.deps.viewersIn(room).catch(() => 1)) > 0 ? room : null)));
    state.rooms = still.filter((r): r is string => r !== null);
    this.countDown();
    const timeUp = state.closesAt !== null && this.deps.now() >= state.closesAt;
    if (!state.rooms.length && (timeUp || !this.socket)) {
      // Closed already by the day's cap: the viewers leaving close nothing, so the cap stays the reason it closed.
      const capped = !this.socket && state.socket.reason === CAPPED;
      this.socket?.close();
      this.socket = null;
      this.stopCounting();
      this.forgetFailures();
      state.closesAt = null;
      if (!capped) state.socket = { open: false, at: this.deps.now(), reason: timeUp ? `no viewer for ${minutes(SOCKET_CLOSE_AFTER_LAST_VIEWER_MS)}` : "dropped with no viewer" };
      await this.save();
      await this.deps.clearAlarm();
      if (!capped) this.deps.log(`live socket closed: ${state.socket.reason}`);
      return;
    }
    if (this.socket && this.spent()) {
      this.socket.close();
      this.socket = null;
      this.stopCounting();
      state.socket = { open: false, at: this.deps.now(), reason: CAPPED };
      await this.save();
      await this.schedule();
      this.deps.log(`live socket closed: ${state.socket.reason}`);
      return;
    }
    let reason = "reopened by the alarm";
    if (this.socket && this.unansweredSince !== null && this.deps.now() - this.unansweredSince >= SOCKET_REOPEN_ALARM_MS) {
      // Dead though never closed: replaced at once, and the opening's reconciliation brings what it missed;
      // one the RPC never confirmed is a failed try, waited out as any other (PIPESCOPE-137).
      const silent = this.deps.now() - this.unansweredSince;
      this.socket.close();
      this.socket = null;
      this.stopCounting();
      state.socket = { open: false, at: this.deps.now(), reason: "stopped answering" };
      if (this.confirmed) {
        this.deps.log(`live socket stopped answering its keepalive for ${silent / 1000} s; reopened`);
        reason = "reopened: the RPC stopped answering";
      } else {
        const wait = this.failedTry();
        this.deps.log(`live socket stopped answering its keepalive for ${silent / 1000} s before the RPC confirmed its subscription; the alarm tries again in ${wait / 1000} s`);
      }
    } else if (this.socket && this.deps.now() - this.keptAliveAt >= SOCKET_KEEPALIVE_MS) {
      // Waiting before it is sent, so an answer however quick clears it.
      this.keptAliveAt = this.deps.now();
      this.unansweredSince ??= this.keptAliveAt;
      this.socket.keepAlive();
    }
    await this.save();
    if (!this.socket && this.mayTry()) await this.open(reason);
    await this.schedule();
  }

  private open(reason: string): Promise<void> {
    this.opening ??= this.openOnce(reason).finally(() => (this.opening = null));
    return this.opening;
  }

  private async openOnce(reason: string): Promise<void> {
    const state = this.state!;
    let socket: Connection;
    /** The socket ended: dropped, or closed after a refusal. Before its subscription was confirmed, that was a failed try. */
    const ended = (why: string, line: string) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.stopCounting();
      state.socket = { open: false, at: this.deps.now(), reason: why };
      if (this.confirmed) this.deps.log(`${line}; the alarm reopens it`);
      else {
        const wait = this.failedTry();
        this.deps.log(`${line}; the alarm tries again in ${wait / 1000} s`);
        void this.schedule().catch(() => {});
      }
      void this.save().catch(() => {});
    };
    try {
      socket = await this.deps.connect(this.deps.accounts(), {
        transaction: (signature) => {
          if (this.socket === socket) this.unansweredSince = null;
          this.deps.transactions([signature]);
        },
        subscribed: () => {
          if (this.socket !== socket) return;
          this.confirmed = true;
          this.unansweredSince = null;
          if (!state.retry) return;
          this.forgetFailures();
          void this.save().catch(() => {});
        },
        refused: (error) => ended(`refused: ${error}`, `live socket refused: ${error}`),
        dropped: () => ended("dropped", "live socket dropped"),
        answered: () => {
          if (this.socket === socket) this.unansweredSince = null;
        },
      });
    } catch (e) {
      this.failedTry();
      await this.save();
      this.deps.log(`live socket could not open: ${describe(e)}`);
      return;
    }
    this.socket = socket;
    this.startCounting();
    this.confirmed = false;
    this.keptAliveAt = this.deps.now();
    this.unansweredSince = null;
    state.socket = { open: true, at: this.deps.now(), reason };
    await this.save();
    this.deps.log(`live socket opened: ${reason}`);
    // What landed between the last cron run and the socket.
    await this.deps.reconcile().catch((e: unknown) => this.deps.log(`the reconciliation as the socket opened failed: ${describe(e)}`));
  }

  async status(): Promise<LiveStatus> {
    const state = await this.loaded();
    return { open: this.socket !== null, rooms: state.rooms, closesAt: state.closesAt, changedAt: state.socket.at || null, reason: state.socket.reason, openTodayMs: this.tally().ms };
  }
}
