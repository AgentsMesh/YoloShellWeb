import { api } from "./api.js";
import { archiveHistoryNote, disposeArchiveTerminal, showArchiveStream, showArchiveTerminal } from "./archiveHistory.js";
import { archivePending, clearFinished, showFinished } from "./archiveFinished.js";
import { ArchiveListing, type HistoryRow } from "./archiveListing.js";
import { byId } from "./dom.js";
import { terminalContext, terminalTitle } from "./model.js";
import { row } from "./rows.js";
import { scope } from "./appSelectors.js";
import { getState } from "./store.js";
import { lifecycleActions } from "./lifecycleState.js";

let listing = new ArchiveListing();
let machineScope: string | undefined;
let revision = 0;

function note(text: string, kind = ""): void {
  const element = byId("archive-note");
  element.textContent = text;
  element.className = `note ${kind}`;
}

function showList(): void {
  revision++;
  disposeArchiveTerminal();
  clearFinished();
  byId("archive-list").hidden = false;
  byId("archive-history").hidden = true;
  byId("archive-back").hidden = true;
  const more = byId<HTMLButtonElement>("archive-more");
  more.hidden = !listing.hasMore;
  more.disabled = false;
  archiveHistoryNote("");
  note(listing.summary());
}

function appendRows(start: number): void {
  const list = byId("archive-list");
  for (let index = start; index < listing.rows.length; index++) {
    const item = listing.rows[index];
    const machine = item.address?.machine ?? "";
    list.append(row("archive", String(index), machine, terminalTitle(item),
      `${listing.labels.get(machine) ?? "Machine"} · ${terminalContext(item)}`, item.finished ? "F" : "A",
      item.finished ? { key: "exited", label: "ended" } : { key: "archived", label: "archived" }, false));
  }
}

async function openHistory(item: HistoryRow): Promise<void> {
  const request = ++revision;
  byId("archive-list").hidden = true;
  byId("archive-more").hidden = true;
  byId("archive-history").hidden = false;
  byId("archive-back").hidden = false;
  disposeArchiveTerminal();
  showArchiveTerminal(false);
  note(terminalTitle(item));
  const machine = item.address?.machine;
  const terminalId = item.address?.terminal_id;
  const runtimeEpoch = item.runtime?.target?.runtime_epoch;
  if (item.finished) {
    showFinished(item, lifecycleActions(item, getState().catalogue.inventory?.hubs?.hubs).archive);
  } else clearFinished();
  if (!machine || !terminalId || !runtimeEpoch) {
    archiveHistoryNote("This session has no retained runtime.");
    return;
  }
  archiveHistoryNote("Loading output…");
  const query = new URLSearchParams({ machine, terminal_id: terminalId, runtime_epoch: runtimeEpoch });
  if (item.finished) query.set("finished", "true");
  try {
    const history = await api.archiveHistory(query);
    if (request !== revision || !byId<HTMLDialogElement>("archive").open) return;
    if (!showArchiveStream(history.data)) {
      archiveHistoryNote("Terminal emulator is unavailable");
      return;
    }
    const size = history.data.byteLength < 1024 ? `${history.data.byteLength} B` : `${Math.round(history.data.byteLength / 1024)} KB`;
    archiveHistoryNote(`${listing.labels.get(machine) ?? "Machine"} · ${size}${history.truncated ? " · partial output" : ""}`);
  } catch (error) {
    if (request === revision) archiveHistoryNote(error instanceof Error ? error.message : "Could not read retained output");
  }
}

async function loadPage(): Promise<void> {
  const request = revision;
  const more = byId<HTMLButtonElement>("archive-more");
  if (more.disabled) return;
  more.disabled = true;
  note("Loading session history…");
  try {
    const position = listing.request(machineScope);
    const page = await api.archive(position.machine, position.cursor);
    if (request !== revision || !byId<HTMLDialogElement>("archive").open) return;
    const start = listing.rows.length;
    listing.append(page, position.retry);
    if (position.retry) byId("archive-list").replaceChildren();
    appendRows(position.retry ? 0 : start);
    more.hidden = !listing.hasMore;
    note(listing.summary());
  } catch (error) {
    if (request === revision) {
      more.hidden = false;
      note(error instanceof Error ? error.message : "Could not load the session history", "bad");
    }
  } finally {
    if (request === revision) more.disabled = false;
  }
}

async function openArchive(): Promise<void> {
  const dialog = byId<HTMLDialogElement>("archive");
  if (!dialog.open) dialog.showModal();
  listing = new ArchiveListing();
  machineScope = scope(getState()) ?? undefined;
  byId("archive-list").replaceChildren();
  showList();
  await loadPage();
}

export function bindArchive(): void {
  byId("archive-open").addEventListener("click", () => void openArchive());
  byId("archive-close").addEventListener("click", () => byId<HTMLDialogElement>("archive").close());
  byId("archive-back").addEventListener("click", showList);
  byId("archive-more").addEventListener("click", () => void loadPage());
  byId("archive-finish").addEventListener("click", () => {
    revision++;
    void archivePending(async () => { if (byId<HTMLDialogElement>("archive").open) await openArchive(); });
  });
  byId("archive-list").addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-kind=archive]");
    const item = button && listing.rows[Number(button.dataset.id)];
    if (item) void openHistory(item);
  });
  byId<HTMLDialogElement>("archive").addEventListener("close", () => {
    if (byId<HTMLDialogElement>("archive").open) return;
    revision++;
    listing = new ArchiveListing();
    byId("archive-list").replaceChildren();
    disposeArchiveTerminal();
    clearFinished();
  });
}
