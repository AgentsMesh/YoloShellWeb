import { HubError } from "../../sdk/src/hub";
import { finishedTerminal, type TerminalPhase } from "../shared/terminalLifecycle";
import { archiveCursor, nextAddress, resumeArchive, type Address } from "./archiveCursor";
import { live } from "./archiveSource";
import { ApiError } from "./errors";
import { terminalView } from "./machineView";

const MAX_PAGES_PER_READ = 4;

export type ArchiveMachine = { hub: string; machine: string; label: string; reachable: boolean };

export type ArchiveOps = {
  machines(): ArchiveMachine[];
  list(hub: string, after: Address | null): Promise<{ terminals: unknown[]; supports?: boolean; next?: Address | null }>;
  history(hub: string, request: Record<string, unknown>): Promise<unknown>;
};

export function lookup(machine: unknown, ops: ArchiveOps): ArchiveMachine {
  if (typeof machine !== "string") throw new ApiError(400, "Invalid machine");
  const found = ops.machines().find((item) => item.machine === machine);
  if (!found) throw new ApiError(400, "Unknown machine");
  return found;
}

/** Walk each reachable origin in stable machine/terminal address order. */
export async function listArchive(machine?: string, ops: ArchiveOps = live, cursor?: string) {
  const known = ops.machines();
  const selected = machine === undefined ? known : [lookup(machine, ops)];
  const ordered = [...selected].sort((a, b) => a.machine.localeCompare(b.machine));
  const resume = cursor === undefined ? null : resumeArchive(cursor, machine);
  const unsupported = new Map<string, string>();
  const unavailable = new Map<string, string>();
  const retries: { machine: string; cursor: string }[] = [];
  const terminals: Record<string, unknown>[] = [];
  let finished = 0;
  let archived = 0;
  let pages = 0;
  let next: string | null = null;
  for (const origin of ordered) {
    if (resume && origin.machine.localeCompare(resume.origin) < 0) continue;
    let after = origin.machine === resume?.origin ? resume.after : null;
    const defer = () => {
      unavailable.set(origin.machine, origin.label);
      retries.push({ machine: origin.machine, cursor: archiveCursor(origin.machine, origin.machine, after) });
    };
    if (!origin.reachable) {
      defer();
      continue;
    }
    do {
      if (pages >= MAX_PAGES_PER_READ) {
        next = archiveCursor(machine, origin.machine, after);
        break;
      }
      pages++;
      try {
        const page = await ops.list(origin.hub, after);
        if (page.supports === false) unsupported.set(origin.machine, origin.label);
        for (const value of page.terminals) {
          const row = value as (TerminalPhase & { address?: { hub_id?: string } }) | null;
          if (!row || row.address?.hub_id !== origin.hub) continue;
          if (row.archived ? page.supports === false : !finishedTerminal(row)) continue;
          const terminal = terminalView(row, origin.hub) as Record<string, unknown>;
          if (row.archived) { terminals.push(terminal); archived++; }
          else { terminals.push({ ...terminal, finished: true }); finished++; }
        }
        try {
          after = nextAddress(page.next, after);
        } catch {
          // A malformed or nonadvancing Hub cursor cannot be retried.
          unavailable.set(origin.machine, origin.label);
          break;
        }
      } catch (error) {
        if (error instanceof HubError && (error.code === -32601 || error.code === -32602)) {
          unsupported.set(origin.machine, origin.label);
        } else defer();
        break;
      }
    } while (after);
    if (next) break;
  }
  const labels = (origins: Map<string, string>) => Array.from(origins, ([machine, label]) => ({ machine, label }));
  return {
    machines: selected.map(({ machine, label, reachable }) => ({ machine, label, reachable })),
    terminals, reachable: ordered.filter(item => item.reachable).length, unsupported: labels(unsupported),
    unavailable: labels(unavailable), retries,
    next, truncated: next !== null, archived, finished,
  };
}
