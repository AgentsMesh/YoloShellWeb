import { expect, spyOn, test } from "bun:test";
import { api, ApiError } from "../browser/api";
import { bindArchive } from "../browser/archive";
import * as history from "../browser/archiveHistory";
import * as dom from "../browser/dom";
import * as rows from "../browser/rows";
import { dispatch, resetStore } from "../browser/store";

class Element extends EventTarget {
  open = false;
  hidden = false;
  disabled = false;
  textContent = "";
  dataset = { id: "0" };
  children: unknown[] = [];
  append(...items: unknown[]) { this.children.push(...items); }
  replaceChildren(...items: unknown[]) { this.children = items; }
  closest() { return this; }
  click() { this.dispatchEvent(new Event("click")); }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event("close")); }
}

for (const [phase, writable] of [["exited", true], ["lost", false]] as const) {
  test(`History pages and reads ${phase} output without archiving`, async () => {
    resetStore();
    const elements = new Map<string, Element>();
    const element = (id: string) => {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id)!;
    };
    using nodes = spyOn(dom, "byId").mockImplementation(id => element(id) as unknown as HTMLElement);
    using renderRow = spyOn(rows, "row").mockReturnValue(new Element() as unknown as HTMLLIElement);
    using renderOutput = spyOn(history, "showArchiveStream").mockReturnValue(true);
    const peers = [{ machine: "machine", label: "Home", reachable: true, capabilities: { terminal_lifecycle: writable } }];
    dispatch({ type: "catalogue/replace", at: 1, snapshot: undefined, inventory: { hubs: { hubs: peers } } });
    const ended = { address: { machine: "machine", terminal_id: "ended" }, runtime: { status: phase, target: { runtime_epoch: "epoch" } }, finished: true };
    const closed = { ...ended, address: { machine: "machine", terminal_id: "archived" }, finished: false, archived: true };
    using list = spyOn(api, "archive").mockResolvedValueOnce({ machines: peers, terminals: [closed], next: "continue" })
      .mockResolvedValue({ machines: peers, terminals: [ended], next: null });
    const bytes = Uint8Array.of(65, 66);
    using read = spyOn(api, "archiveHistory").mockResolvedValue({ data: bytes, truncated: false });
    using mutation = spyOn(api, "lifecycle").mockResolvedValue({});
    bindArchive();
    element("archive-open").click();
    await Bun.sleep(0);
    element("archive-more").click();
    await Bun.sleep(0);
    expect(list.mock.calls).toEqual([[undefined, undefined], [undefined, "continue"]]);
    expect(element("archive-list").children.length).toBe(2);
    expect(element("archive-more").hidden).toBe(true);
    element("archive-list").dataset.id = "1";
    element("archive-list").click();
    await Bun.sleep(0);
    expect(Object.fromEntries(read.mock.calls[0][0])).toEqual({ machine: "machine", terminal_id: "ended", runtime_epoch: "epoch", finished: "true" });
    expect(renderOutput).toHaveBeenCalledWith(bytes);
    expect(mutation).not.toHaveBeenCalled();
    expect(element("archive-finish").hidden).toBe(!writable);
    element("archive-back").click();
    read.mockRejectedValueOnce(new ApiError(409, "Finished output requires an updated Hub"));
    element("archive-list").click();
    await Bun.sleep(0);
    expect(element("archive-history-note").textContent).toContain("updated Hub");
    expect(mutation).not.toHaveBeenCalled();
    element("archive-finish").click();
    await Bun.sleep(0);
    expect(mutation).toHaveBeenCalledTimes(writable ? 1 : 0);
    element("archive-close").click();
  });
}
