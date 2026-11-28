import { expect, mock, spyOn, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { HubClient } from "../../sdk/src/hub";
import { HubTimeoutError } from "../../sdk/src/hubWire";
import { TerminalControl } from "../browser/terminalControl";
import * as hub from "../server/hub";
import { attachControl, closeTerminals, releaseControlForPrompt, terminalActorCount, type ControlHandle } from "../server/terminalRegistry";
import type { TerminalControlFrame } from "../shared/protocol";

const target = { address: { hub_id: "hub", terminal_id: "terminal" }, runtime_epoch: "epoch" };
const settle = () => releaseControlForPrompt(target, "observer");
const noop = () => {};

function runIdleTimer(idle: () => void) {
  const original = globalThis.setTimeout;
  return spyOn(globalThis, "setTimeout").mockImplementation(((fn, ms, ...args) =>
    ms === 15_000 ? original(() => { fn(...args); idle(); }, 0) : original(fn, ms, ...args)) as typeof setTimeout);
}

function tab(id: string, onFrame?: (frame: TerminalControlFrame, control: TerminalControl) => void) {
  const takes: string[] = [];
  const frames: TerminalControlFrame[] = [];
  let handle: ControlHandle;
  const control = new TerminalControl({
    sendTake(explicit, revision) {
      const message = JSON.stringify({ type: "take", explicit, take_revision: revision });
      takes.push(message);
      handle.message(message);
    },
    sendInput: (data) => handle.message(data), sendRelease: () => handle.message('{"type":"release"}'),
    setInputNotice: noop, setStdin: noop, setStatus: noop, showTake: noop, showError: noop, clearError: noop, focus: noop, fit: noop,
  }, false);
  control.setStream(true, false);
  const ws = {
    readyState: 1, close: noop, send(data: string) {
      const frame = JSON.parse(data) as TerminalControlFrame;
      frames.push(frame);
      control.control(frame);
      onFrame?.(frame, control);
    },
  } as unknown as ServerWebSocket<unknown>;
  handle = attachControl(ws, target, id);
  return { control, handle, frames, takes };
}

test("an unconfirmed write fences queued intents, reconnects and an idle actor until a fresh Take control click", async () => {
  const write = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<void>();
  const observation = Promise.withResolvers<void>();
  const idle = Promise.withResolvers<void>();
  using timers = runIdleTimer(idle.resolve);
  let generation: number | null = null;
  const modes: unknown[] = [];
  const upstream = {
    connected: true, close: noop, release: mock(async () => {}), input: mock(async () => ({})),
    async observeLease() {
      if (modes.length === 1) { reading.resolve(); await observation.promise; }
      return { lease: generation === null ? null : { generation } };
    },
    async lease(request: { mode: unknown }) {
      modes.push(request.mode);
      if (modes.length === 1) { started.resolve(); await write.promise; }
      generation = (generation ?? 0) + 1;
      return { grant: { generation, renew_after_ms: 5_000 } };
    },
  };
  using endpoint = spyOn(hub, "hubEndpoint").mockReturnValue({ socket: "/test", hubId: "hub" });
  using connect = spyOn(HubClient, "connect").mockResolvedValue(upstream as unknown as HubClient);
  try {
    const first = tab("a", (frame, control) => {
      // The SDK publishes lost before the rejected mutation reaches the broker.
      if (frame.type === "lease" && frame.state === "lost" && !frame.take_required) control.input(Uint8Array.of(66));
    });
    first.control.input(Uint8Array.of(65));
    await started.promise;
    const staleClick = JSON.stringify({ ...JSON.parse(first.takes[0]), explicit: true });
    first.handle.message(staleClick);
    generation = 9;
    write.reject(new HubTimeoutError("lease reply timed out"));
    await reading.promise;
    const reconnect = tab("b");
    reconnect.control.input(Uint8Array.of(67));
    reconnect.handle.message('{"type":"take"}');
    observation.resolve();
    await settle();
    expect(modes).toEqual([{ mode: "acquire" }]);
    expect(JSON.parse(first.takes[0])).toMatchObject({ explicit: false });
    expect(first.takes).toHaveLength(2);
    expect(reconnect.frames).toContainEqual(expect.objectContaining({ type: "lease", take_required: true }));
    expect(reconnect.frames).toContainEqual(expect.objectContaining({ type: "error", message: expect.stringContaining("Reload this page") }));
    expect(reconnect.takes).toEqual([]);
    first.handle.close();
    reconnect.handle.close();
    await idle.promise;
    expect(terminalActorCount()).toBe(0);

    const fresh = tab("c");
    expect(fresh.frames).toContainEqual(expect.objectContaining({ type: "lease", take_required: true }));
    fresh.handle.message(staleClick);
    fresh.handle.message('{"type":"take"}');
    await settle();
    expect(modes).toHaveLength(1);
    fresh.control.requestControl(true);
    await settle();
    expect(fresh.control.controlled).toBe(true);
    expect(modes).toEqual([{ mode: "acquire" }, { mode: "take_control", observed_generation: 9 }]);
    expect(upstream.input).toHaveBeenCalledTimes(0);
    fresh.control.release();
    fresh.handle.message(fresh.takes[0]);
    await settle();
    expect(modes).toHaveLength(2);
  } finally { observation.resolve(); closeTerminals(); }
});

test("reconnecting after an actor retires with an outstanding mutation requires a click", async () => {
  const idle = Promise.withResolvers<void>(), started = Promise.withResolvers<void>(), write = Promise.withResolvers<void>();
  using timers = runIdleTimer(idle.resolve);
  const upstream = {
    connected: true, close: noop, observeLease: async () => ({ lease: null }),
    lease: mock(async () => { started.resolve(); await write.promise; }),
  };
  using endpoint = spyOn(hub, "hubEndpoint").mockReturnValue({ socket: "/test", hubId: "hub" });
  using connect = spyOn(HubClient, "connect").mockResolvedValue(upstream as unknown as HubClient);
  try {
    const first = tab("a");
    first.control.input(Uint8Array.of(65));
    await started.promise;
    first.handle.close();
    await idle.promise;
    const next = tab("b");
    expect(next.frames).toContainEqual(expect.objectContaining({ type: "lease", take_required: true }));
    next.control.input(Uint8Array.of(66));
    await settle();
    expect(next.takes).toEqual([]);
    expect(upstream.lease).toHaveBeenCalledTimes(1);
  } finally { write.reject(new HubTimeoutError("lease reply timed out")); closeTerminals(); }
});

test("a legacy take can claim a free writer and preserves an existing writer", async () => {
  let generation: number | null = 4;
  const upstream = {
    connected: true, close: noop, release: mock(async () => {}),
    observeLease: async () => ({ lease: generation === null ? null : { generation } }),
    lease: mock(async () => ({ grant: { generation: 5, renew_after_ms: 5_000 } })),
    input: mock(async () => ({})),
  };
  using endpoint = spyOn(hub, "hubEndpoint").mockReturnValue({ socket: "/test", hubId: "hub" });
  using connect = spyOn(HubClient, "connect").mockResolvedValue(upstream as unknown as HubClient);
  try {
    const first = tab("first"), second = tab("second");
    first.handle.message('{"type":"take"}');
    await settle();
    expect(upstream.lease).toHaveBeenCalledTimes(0);
    expect(first.frames).toContainEqual(expect.objectContaining({ type: "error", message: expect.stringContaining("Reload this page") }));
    generation = null;
    first.control.input(Uint8Array.of(65));
    await settle();
    expect(first.control.controlled).toBe(true);
    expect(upstream.input).toHaveBeenCalledTimes(1);
    expect(upstream.lease).toHaveBeenCalledTimes(1);
    second.handle.message('{"type":"take"}');
    await settle();
    expect(first.control.controlled).toBe(true);
    expect(second.control.controlled).toBe(false);
    second.control.requestControl(true);
    await settle();
    expect(second.control.controlled).toBe(true);
    expect(first.control.controlled).toBe(false);
    expect(upstream.lease).toHaveBeenCalledTimes(1);
  } finally { closeTerminals(); }
});
