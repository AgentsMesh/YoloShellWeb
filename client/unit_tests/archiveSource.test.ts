import { describe, expect, test } from "bun:test";
import type { archive, read } from "../server/hub";
import { machineFor } from "../server/machineHandles";
import { archiveOps } from "../server/archiveSource";

function source(methods: string[]) {
  const calls: { method: string; destination: string }[] = [];
  const client = {
    request: async (method: string, params: unknown, destination: string) => {
      calls.push({ method, destination });
      if (method === "hello") return { hello: { methods } };
      expect(method).toBe("list");
      expect(params).toEqual({ include_archived: true, after: null });
      return { terminals: [{ archived: true }], next: null };
    },
    readTerminalHistory: async (_request: unknown, destination: string) => {
      calls.push({ method: "history", destination });
      return { history: {} };
    },
  };
  const at = async (
    _hub: string,
    operation: (value: typeof client) => Promise<unknown>,
  ) => operation(client);
  const peer = crypto.randomUUID();
  const ops = archiveOps(
    at as unknown as typeof read,
    at as unknown as typeof archive,
    () => [{ hub: peer, machine: machineFor(peer), label: "Peer", reachable: true }],
  );
  return { calls, ops, peer };
}

describe("archive Hub source", () => {
  test("addresses every peer call at that peer instead of the entry Hub", async () => {
    const { calls, ops, peer } = source(["read_terminal_history"]);
    expect(await ops.list(peer, null)).toEqual({
      terminals: [{ archived: true }],
      supports: true, next: null,
    });
    await ops.history(peer, { target: {} });
    expect(calls).toEqual([
      { method: "hello", destination: peer },
      { method: "list", destination: peer },
      { method: "history", destination: peer },
    ]);
  });

  test("can list finished sessions even on a peer without retained history", async () => {
    const { calls, ops, peer } = source([]);
    expect(await ops.list(peer, null)).toEqual({ terminals: [{ archived: true }], supports: false, next: null });
    expect(calls).toEqual([{ method: "hello", destination: peer }, { method: "list", destination: peer }]);
  });
});
