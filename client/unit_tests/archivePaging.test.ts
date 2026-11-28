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
