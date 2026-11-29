import { expect, test } from "bun:test";
import { ArchiveListing } from "../browser/archiveListing";
import { listArchive, type ArchiveOps } from "../server/archiveList";
import { machineFor } from "../server/machineHandles";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

test("resumes native pages across origins, beyond 500 rows and 64 Hub pages per machine", async () => {
  const origins = [id(1), id(2)];
  const machines = origins.map((hub, i) => ({ hub, machine: machineFor(hub), label: "Peer " + i, reachable: true }));
  const addresses = origins.flatMap((hub_id) => Array.from({ length: 520 }, (_, i) => ({ hub_id, terminal_id: id(100 + i) })));
  const calls = new Set<string>();
  const ops: ArchiveOps = {
    machines: () => machines,
    list: async (hub, after) => {
      const start = after ? addresses.findIndex(a => a.hub_id === after.hub_id && a.terminal_id === after.terminal_id) + 1 : 0;
      const key = hub + ":" + start;
      expect(calls.has(key)).toBe(false);
      calls.add(key);
      // Federated "list" may include rows from both origins. The browser sees only the owning machine's rows.
      const page = addresses.slice(start, start + 8);
      return { terminals: page.map(address => ({ address, archived: true })), next: start + 8 < addresses.length ? page.at(-1)! : null };
    },
    history: async () => { throw new Error("unexpected history"); },
  };
  const listing = new ArchiveListing();
  let reads = 0;
  do {
    const page = await listArchive(undefined, ops, listing.next ?? undefined);
    for (const hub of origins) expect(JSON.stringify(page)).not.toContain(hub);
    listing.append(page);
    expect(++reads).toBeLessThan(80);
  } while (listing.next);
  expect(calls.size).toBe(260);
  expect(listing.rows.length).toBe(1040);
  expect(listing.summary()).toContain("1040 archived");
  for (const origin of machines) expect(listing.rows.filter(row => row.address?.machine === origin.machine)).toHaveLength(520);
});

test("a cursor remembers the scope and a stalled Hub cursor is surfaced to the user", async () => {
  const hub = id(1), machine = machineFor(hub);
  let n = 0;
  const ops: ArchiveOps = {
    machines: () => [{ hub, machine, label: "Home", reachable: true }],
    list: async () => ({ terminals: [], next: { hub_id: hub, terminal_id: id(Math.min(++n, 6)) } }),
    history: async () => ({}),
  };
  const first = await listArchive(machine, ops);
  expect(first.next).toBeString();
  await expect(listArchive(undefined, ops, first.next!)).rejects.toThrow("cursor");
  const second = await listArchive(machine, ops, first.next!);
  expect(second.next).toBeNull();
  expect(second.unavailable).toEqual([{ machine, label: "Home" }]);
});

test("an interrupted origin resumes at its own cursor while other machines finish", async () => {
  for (const disconnected of [true, false]) {
    const peers = [id(1), id(2)].map(hub => ({ hub, machine: machineFor(hub), label: hub, reachable: true }))
      .sort((a, b) => a.machine.localeCompare(b.machine));
    const [first, last] = peers;
    let failing = false;
    const ops: ArchiveOps = {
      machines: () => peers,
      list: async (hub, after) => {
        if (hub === first.hub && failing) throw new Error("connection lost");
        const n = after ? Number(after.terminal_id.slice(-3)) + 1 : 1;
        const address = { hub_id: hub, terminal_id: id(n) };
        return { terminals: [{ address, archived: true }], next: hub === first.hub && n < 6 ? address : null };
      },
      history: async () => ({}),
    };
    const listing = new ArchiveListing();
    listing.append(await listArchive(undefined, ops));
    first.reachable = !disconnected;
    failing = true;
    listing.append(await listArchive(undefined, ops, listing.next!));
    expect(listing.rows.some(row => row.address?.machine === last.machine)).toBe(true);
    expect(listing.hasMore).toBe(true);
    expect(listing.summary()).toContain("could not list");
    first.reachable = true;
    failing = false;
    const retry = listing.request();
    expect(retry.machine).toBe(first.machine);
    listing.append(await listArchive(retry.machine, ops, retry.cursor), retry.retry);
    expect(listing.rows).toHaveLength(7);
    expect(listing.hasMore).toBe(false);
    expect(listing.summary()).not.toContain("could not list");
  }
});

test("a removed machine cannot starve a reachable peer in the retry queue", async () => {
  const origins = [id(1), id(2)].map(hub => ({ hub, machine: machineFor(hub), label: hub, reachable: false }));
  let known = [...origins];
  const ops: ArchiveOps = {
    machines: () => known,
    list: async hub => ({ terminals: [{ address: { hub_id: hub, terminal_id: id(7) }, archived: true }], next: null }),
    history: async () => ({}),
  };
  const listing = new ArchiveListing();
  listing.append(await listArchive(undefined, ops));
  const removed = listing.request();
  known = origins.filter(o => o.machine !== removed.machine).map(o => ({ ...o, reachable: true }));
  await expect(listArchive(removed.machine, ops, removed.cursor)).rejects.toThrow("Unknown machine");
  const retry = listing.request();
  expect(retry.machine).toBe(known[0].machine);
  listing.append(await listArchive(retry.machine, ops, retry.cursor), retry.retry);
  expect(listing.rows).toHaveLength(1);
});
