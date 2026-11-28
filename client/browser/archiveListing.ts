import type { Terminal } from "./types.js";

export type HistoryRow = Terminal & { finished?: boolean };
type Machine = { machine: string; label: string };
export type HistoryPage = {
  terminals: HistoryRow[];
  machines: Machine[];
  unsupported?: Machine[];
  unavailable?: Machine[];
  retries?: { machine: string; cursor: string }[];
  next?: string | null;
};

/** Append one page in the machine and terminal address order supplied by the Hub. */
export class ArchiveListing {
  readonly rows: HistoryRow[] = [];
  readonly labels = new Map<string, string>();
  private readonly unavailable = new Set<string>();
  private readonly unsupported = new Set<string>();
  private readonly seen = new Set<string>();
  private readonly retries = new Map<string, string>();
  next: string | null = null;
  private finished = 0;

  get hasMore(): boolean { return this.next !== null || this.retries.size > 0; }

  request(scope?: string): { machine?: string; cursor?: string; retry?: string } {
    if (this.next !== null || !this.retries.size) return { machine: scope, cursor: this.next ?? undefined };
    const [machine, cursor] = this.retries.entries().next().value!;
    // An origin may disappear while the dialog is open. Let other pending
    // origins progress even if this request fails before returning a page.
    this.retries.delete(machine);
    this.retries.set(machine, cursor);
    return { machine, cursor, retry: machine };
  }

  append(page: HistoryPage, retry?: string): void {
    if (retry) {
      this.retries.delete(retry);
      this.unavailable.delete(retry);
      if (page.next) this.retries.set(retry, page.next);
    } else this.next = page.next ?? null;
    for (const pending of page.retries ?? []) this.retries.set(pending.machine, pending.cursor);
    for (const machine of page.machines) this.labels.set(machine.machine, machine.label);
    for (const machine of page.unsupported ?? []) this.unsupported.add(machine.machine);
    for (const machine of page.unavailable ?? []) this.unavailable.add(machine.machine);
    for (const item of page.terminals) {
      const key = JSON.stringify([item.address?.machine, item.address?.terminal_id]);
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      this.rows.push(item);
      if (item.finished) this.finished++;
    }
    if (retry) this.rows.sort((a, b) =>
      (a.address?.machine ?? "").localeCompare(b.address?.machine ?? "") ||
      (a.address?.terminal_id ?? "").localeCompare(b.address?.terminal_id ?? ""));
  }

  summary(): string {
    const archived = this.rows.length - this.finished;
    const labels = (handles: Set<string>) => [...handles].map(id => this.labels.get(id) ?? id).join(", ");
    return [
      archived ? `${archived} archived` : "",
      this.finished ? `${this.finished} finished` : "",
      this.rows.length || this.next ? "Ordered by machine and terminal ID" : "No ended or archived sessions",
      this.unsupported.size ? `retained output unsupported on ${labels(this.unsupported)}` : "",
      this.unavailable.size ? `could not list ${labels(this.unavailable)}` : "",
    ].filter(Boolean).join(" · ");
  }
}
