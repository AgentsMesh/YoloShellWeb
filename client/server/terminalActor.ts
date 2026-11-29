import type { ServerWebSocket } from "bun";
import type { TerminalTarget } from "./target";
import { TerminalControlFanout } from "./terminalControlFanout";
import { TerminalLease, UnconfirmedLease, WriterOccupied } from "./terminalLease";
import { TerminalStream } from "./terminalStream";

const IDLE_MS = 15_000;

/** One upstream PTY stream/lease shared by every browser tab for an epoch. */
export class TerminalActor {
  private readonly stream: TerminalStream;
  private readonly control: TerminalControlFanout;
  private readonly lease: TerminalLease;
  private controlQueue: Promise<void> = Promise.resolve();
  private idle: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(
    target: TerminalTarget,
    private readonly onIdle: (requiredRevision?: number) => void,
    requiredRevision?: number,
  ) {
    this.stream = new TerminalStream(target, () => this.close());
    this.control = new TerminalControlFanout(() => this.lease.discardInput(), requiredRevision);
    this.lease = new TerminalLease(
      target,
      (state) => this.onLease(state),
      (error) => this.onLeaseError(error),
    );
  }

  attachOutput(ws: ServerWebSocket<unknown>): void {
    this.cancelIdle();
    this.stream.attach(ws);
  }

  history(limit: number): { data: Uint8Array; truncated: boolean } | null {
    return this.stream.history(limit);
  }

  detachOutput(ws: ServerWebSocket<unknown>): void {
    this.stream.detach(ws);
    this.maybeIdle();
  }

  attachControl(ws: ServerWebSocket<unknown>, clientId: string): void {
    this.cancelIdle();
    this.control.add(ws, clientId);
  }

  detachControl(ws: ServerWebSocket<unknown>, clientId: string): void {
    if (this.closed) return;
    const wasController = this.control.remove(ws, clientId);
    if (wasController || this.control.count === 0) {
      this.enqueueControl(async () => {
        if (!this.control.controlledBy) await this.releaseLease();
      });
    }
    this.maybeIdle();
  }

  message(ws: ServerWebSocket<unknown>, clientId: string, message: string | Uint8Array): void {
    if (this.closed || !this.control.has(ws, clientId)) return;
    if (message instanceof Uint8Array) {
      if (this.control.controlledBy === clientId) this.lease.enqueue(message);
      return;
    }
    let value: { type?: unknown; cols?: unknown; rows?: unknown; explicit?: boolean; take_revision?: number };
    try {
      value = JSON.parse(message);
    } catch {
      return;
    }
    if (value.type === "take") this.enqueueControl(() => this.take(ws, clientId, value.explicit === true, value.take_revision));
    else if (value.type === "release") this.enqueueControl(() => this.release(clientId));
    else if (value.type === "resize" && typeof value.cols === "number" && typeof value.rows === "number") {
      if (this.control.controlledBy === clientId) {
        void this.lease
          .resize(value.cols, value.rows)
          .then(() => this.stream.resize(value.cols as number, value.rows as number));
      }
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.cancelIdle();
    if (this.lease.pendingWrite && this.control.requiredRevision === undefined) this.control.requireTake();
    this.stream.close();
    this.control.close();
    void this.lease.close();
    this.onIdle(this.control.requiredRevision);
  }

  /**
   * Hand the writer lease to a prompt from the tab that currently controls
   * this terminal. A different tab is a real conflict and is left alone.
   */
  async releaseForPrompt(clientId: string): Promise<void> {
    if (this.closed) return;
    await this.queueControl(async () => {
      if (this.closed || !this.control.owns(clientId)) return;
      this.control.release();
      await this.releaseLease();
    });
  }

  private enqueueControl(operation: () => Promise<void>): void {
    void this.queueControl(operation);
  }

  private queueControl(operation: () => Promise<void>): Promise<void> {
    this.controlQueue = this.controlQueue.then(operation).catch((error) => {
      this.control.error(error instanceof Error ? error.message : "Terminal control failed");
    });
    return this.controlQueue;
  }

  private async take(ws: ServerWebSocket<unknown>, clientId: string, explicit: boolean, revision?: number): Promise<void> {
    if (this.closed || !this.control.has(ws, clientId)) return;
    const nextStep = revision === undefined
      ? "Reload this page to get the updated Take control button."
      : "Select Take control to try again.";
    if (!this.control.acceptsTake(clientId, explicit, revision)) {
      this.control.deny(clientId, `Terminal control changed. ${nextStep}`);
      return;
    }
    if (this.control.controlledBy === clientId && this.lease.state === "controlled") {
      this.control.assign(clientId);
      return;
    }
    this.control.acquire(clientId, explicit);
    try {
      if (this.lease.state !== "controlled") {
        const held = await this.lease.take(explicit);
        if (this.closed) return;
        if (!held) throw new Error("Terminal control is unavailable");
      }
      if (!this.control.has(ws, clientId)) {
        await this.releaseLease();
        return;
      }
      this.control.assign(clientId);
    } catch (error) {
      if (this.closed) return;
      const message = error instanceof UnconfirmedLease || error instanceof WriterOccupied
        ? `${error.message} ${nextStep}`
        : error instanceof Error ? error.message : "Terminal control failed";
      this.control.deny(clientId, message, error instanceof UnconfirmedLease);
      if (this.lease.state !== "controlled") this.control.observe();
    }
  }

  private async release(clientId: string): Promise<void> {
    if (this.control.controlledBy !== clientId) return;
    this.control.release();
    await this.releaseLease();
  }

  private async releaseLease(): Promise<void> {
    await this.lease.release();
    if (this.control.count > 0) this.control.observe();
  }

  private onLeaseError(error: Error): void {
    if (this.closed) return;
    this.control.error(error.message);
    // A dead private Hub session must not leave every tab "controlled" while
    // input is dropped by the actor; drop it so the next keystroke reopens.
    if (this.lease.connected) return;
    void this.lease.drop();
    this.control.lost();
  }

  private onLease(state: string): void {
    if (this.closed) return;
    if (state === "unconfirmed") this.control.requireTake();
    else if (state === "lost") this.control.lost();
    else if (state === "observing" || state === "released") this.control.observe();
  }

  private maybeIdle(): void {
    if (this.idle || this.closed) return;
    if (this.stream.count > 0 || this.control.count > 0) return;
    this.idle = setTimeout(() => this.close(), IDLE_MS);
  }

  private cancelIdle(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
  }
}
