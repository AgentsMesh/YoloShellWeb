import { HubError, TerminalSession, type SessionState } from "../../sdk/src/index.ts";
import { hubEndpoint } from "./hub";
import type { TerminalTarget } from "./target";

export class UnconfirmedLease extends Error {}
export class WriterOccupied extends Error {}

/** The actor's single Hub lease/input session; tabs only provide intents. */
export class TerminalLease {
  private session: TerminalSession | null = null;
  private taking: Promise<boolean> | null = null;
  private closed = false;
  private writing = false;
  private readonly connect: () => Promise<TerminalSession>;

  constructor(
    target: TerminalTarget,
    private readonly onChange: (state: SessionState | "unconfirmed") => void,
    onError: (error: Error) => void,
    connect?: () => Promise<TerminalSession>,
  ) {
    this.connect =
      connect ??
      (() => TerminalSession.open(hubEndpoint(), target, onChange, onError));
  }

  get state(): SessionState {
    return this.session?.state ?? "observing";
  }

  get connected(): boolean {
    return this.session?.connected ?? false;
  }

  get pendingWrite(): boolean {
    return this.writing;
  }

  take(explicit: boolean): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    this.taking ??= this.takeFromHub(explicit).finally(() => { this.taking = null; });
    return this.taking;
  }

  private async takeFromHub(explicit: boolean): Promise<boolean> {
    if (this.session && !this.session.connected) await this.release();
    let session: TerminalSession;
    let generation: number | null;
    try {
      session = await this.open();
      if (this.closed) return false;
      if (session.connected && session.state === "controlled") return true;
      if (!session.connected) throw new Error("Terminal control disconnected");
      generation = await session.observe();
    } catch (error) {
      if (this.closed) return false;
      if (error instanceof HubError) throw error;
      await this.release();
      session = await this.open();
      if (this.closed) return false;
      generation = await session.observe();
    }
    if (this.closed || this.session !== session) return false;
    if (generation !== null && !explicit) throw new WriterOccupied("A writer controls this terminal.");
    this.writing = true;
    try {
      if (generation === null) await session.acquire();
      else await session.take(generation);
    } catch (error) {
      if (this.closed) return false;
      const code = error instanceof HubError ? (error.data as { code?: string } | null)?.code : undefined;
      if (error instanceof HubError && error.code !== -32603 && code !== "outcome_unknown") throw error;
      this.onChange("unconfirmed");
      // observe_lease exposes the current writer, but cannot recover a missing secret grant.
      // Replaying even the original request may create a new grant. Only observe here.
      await this.release();
      let holder = "The current writer could not be checked.";
      try {
        const current = await (await this.open()).observe();
        holder = current === null ? "There is currently no writer." : `A writer holds generation ${current}.`;
      } catch { /* Keep the original write outcome uncertain. */ }
      if (this.closed) return false;
      throw new UnconfirmedLease(`Control was not confirmed. ${holder}`);
    } finally {
      this.writing = false;
    }
    return !this.closed && this.session === session && this.state === "controlled";
  }

  discardInput(): boolean {
    return this.session?.discardInput() ?? false;
  }

  enqueue(data: Uint8Array): void {
    if (this.session?.state === "controlled") this.session.enqueue(data);
  }

  resize(cols: number, rows: number): Promise<void> {
    return this.session?.resize(cols, rows) ?? Promise.resolve();
  }

  async release(): Promise<void> {
    const session = this.session;
    this.session = null;
    await session?.close();
  }

  /** Drops a session whose Hub sockets failed; the next take opens a fresh one. */
  drop(): Promise<void> {
    return this.release();
  }

  async close(): Promise<void> {
    this.closed = true;
    // A connect or acquire already on the wire can still return a session or grant.
    // The control request reports its own failure to the caller.
    await this.taking?.catch(() => false);
    await this.release();
  }

  private async open(): Promise<TerminalSession> {
    if (this.closed) throw new Error("Terminal control is closed");
    this.session ??= await this.connect();
    return this.session;
  }
}
