import type { Terminal } from "./types.js";

export type HistoryRow = Terminal & { finished?: boolean };
type Machine = { machine: string; label: string };
export type HistoryPage = {
  terminals: HistoryRow[];
  machines: Machine[];
  unsupported?: Machine[];
  unavailable?: Machine[];
  next?: string | null;
};

/** Append one page in the machine and terminal address order supplied by the Hub. */
export class ArchiveListing {
  readonly rows: HistoryRow[] = [];
  readonly labels = new Map<string, string>();
  private readonly unavailable = new Set<string>();
  private readonly unsupported = new Set<string>();
  private readonly seen = new Set<string>();
  next: string | null = null;
  private finished = 0;

  append(page: HistoryPage): void {
    for (const machine of page.machines) this.labels.set(machine.machine, machine.label);
    for (const machine of page.unsupported ?? []) this.unsupported.add(machine.label);
    for (const machine of page.unavailable ?? []) this.unavailable.add(machine.label);
    for (const item of page.terminals) {
      const key = JSON.stringify([item.address?.machine, item.address?.terminal_id]);
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      this.rows.push(item);
      if (item.finished) this.finished++;
    }
    this.next = page.next ?? null;
  }

  summary(): string {
    const archived = this.rows.length - this.finished;
    return [
      archived ? `${archived} archived` : "",
      this.finished ? `${this.finished} finished` : "",
      this.rows.length || this.next ? "Ordered by machine and terminal ID" : "No ended or archived sessions",
      this.unsupported.size ? `retained output unsupported on ${[...this.unsupported].join(", ")}` : "",
      this.unavailable.size ? `could not list ${[...this.unavailable].join(", ")}` : "",
    ].filter(Boolean).join(" · ");
  }
}
