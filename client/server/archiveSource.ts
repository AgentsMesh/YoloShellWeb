import type { ArchiveOps } from "./archiveList";
import { getCatalogue } from "./catalogueService";
import { archive, read } from "./hub";
import type { Address } from "./archiveCursor";

type Machine = { hub: string; machine: string; label: string; reachable: boolean };
type Read = typeof read;
type Archive = typeof archive;

/**
 * Hub-backed archive data access. `read`/`archive` only choose a pool lane, so
 * every call must carry the destination Hub explicitly; otherwise a peer's
 * archive read would be answered by the entry Hub.
 */
export function archiveOps(
  readAt: Read = read,
  archiveAt: Archive = archive,
  machines: () => Machine[] = () => getCatalogue().machines(),
): ArchiveOps {
  return {
    machines,
    list: (hub, after) =>
      readAt(hub, async (client) => {
        const hello = (await client.request("hello", {}, hub)) as {
          hello?: { methods?: unknown };
        };
        const methods = Array.isArray(hello.hello?.methods) ? hello.hello.methods : [];
        const reply = await client.request("list", { include_archived: true, after }, hub) as
          { terminals?: unknown[]; next?: Address | null };
        if (!Array.isArray(reply.terminals)) throw new Error("The terminal catalogue is unavailable");
        return { terminals: reply.terminals, next: reply.next ?? null, supports: methods.includes("read_terminal_history") };
      }),
    history: (hub, request) =>
      archiveAt(hub, (client) => client.readTerminalHistory(request, hub)),
  };
}

export const live = archiveOps();
