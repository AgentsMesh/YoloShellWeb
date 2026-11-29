import { api } from "./api.js";
import { archiveHistoryNote } from "./archiveHistory.js";
import { byId } from "./dom.js";
import type { Terminal } from "./types.js";

export type FinishedRow = Terminal & { finished?: boolean };

let pending: FinishedRow | null = null;

function button(): HTMLButtonElement {
  return byId<HTMLButtonElement>("archive-finish");
}

export function clearFinished(): void {
  pending = null;
  button().hidden = true;
  button().disabled = false;
}

/** Archiving is an explicit lifecycle action, independent of viewing output. */
export function showFinished(item: FinishedRow, allowed: boolean): void {
  pending = allowed ? item : null;
  button().hidden = !allowed;
  button().disabled = !item.runtime?.target?.runtime_epoch;
}

export async function archivePending(refresh: () => Promise<void>): Promise<void> {
  const item = pending;
  const epoch = item?.runtime?.target?.runtime_epoch;
  const machine = item?.address?.machine;
  const terminalId = item?.address?.terminal_id;
  if (!item || !epoch || !machine || !terminalId) return;
  button().disabled = true;
  archiveHistoryNote("Archiving…");
  try {
    await api.lifecycle({
      machine,
      terminal_id: terminalId,
      runtime_epoch: epoch,
      action: "archive",
    });
    if (pending !== item) return;
    archiveHistoryNote("Archived");
    await refresh();
  } catch (error) {
    if (pending !== item) return;
    button().disabled = false;
    archiveHistoryNote(error instanceof Error ? error.message : "Archive failed");
  }
}
