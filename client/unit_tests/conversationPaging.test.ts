import { describe, expect, spyOn, test } from "bun:test";
import { api } from "../browser/api";
import * as conversation from "../browser/conversation";
import { frame, loadOlder } from "../browser/conversationController";
import * as dom from "../browser/dom";
import * as render from "../browser/render";
import { dispatch, getState, resetStore } from "../browser/store";
import type { ConversationResult } from "../browser/types";

function choose(id: string) {
  dispatch({ type: "selection/choose", intent: { kind: "agent", id, machine: "home" } });
}

function latest(id: number) {
  dispatch({ type: "conversation/latest", entries: [{ id: [id] }], nextCursor: { before: id }, partial: [] });
}

describe("chat history request ownership", () => {
  for (const change of ["A to B", "A to B to A", "Chat to Terminal to Chat", "same agent rewrites history", "same agent clears history"]) {
    for (const result of ["page", "error", "unavailable"]) {
      test(`${change} ignores the previous ${result} and preserves the new load`, async () => {
        resetStore();
        const agents = ["A", "B"].map(id => ({
          cursor: { target: { address: { machine: "home", agent_id: id }, execution_id: id } },
          terminal: { address: { machine: "home", terminal_id: id }, runtime_epoch: id },
          lifecycle: { state: "running" }, freshness: "current", reachability: "reachable",
        }));
        dispatch({ type: "catalogue/replace", at: 1, snapshot: undefined, inventory: {
          hubs: { hubs: [{ machine: "home", reachable: true }] }, agents: { agents }, terminals: { terminals: [] },
        } });
        const view = { scrollHeight: 300, scrollTop: 47 } as HTMLElement;
        using node = spyOn(dom, "byId").mockReturnValue(view);
        using chat = spyOn(conversation, "renderConversation").mockImplementation(() => {});
        using pane = spyOn(render, "renderPane").mockImplementation(() => {});
        using sidebar = spyOn(render, "renderSidebar").mockImplementation(() => {});
        using status = spyOn(render, "renderStatus").mockImplementation(() => {});
        const stale = Promise.withResolvers<ConversationResult>(), fresh = Promise.withResolvers<ConversationResult>();
        using apiCall = spyOn(api, "conversation").mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise);
        choose("A");
        const pushed = (generation: number, empty = false) => frame({
          type: "conversation", key: "home:A:A:A:A", reading: { status: "page", page: {
            history_generation: [generation], entries: empty ? [] : [{ id: [generation] }], next_cursor: empty ? null : { before: generation },
          } },
        });
        pushed(1);
        const first = loadOlder();
        if (change.startsWith("Chat")) {
          dispatch({ type: "selection/lens", lens: "terminal" });
          dispatch({ type: "selection/lens", lens: "chat" });
        } else if (!change.startsWith("same agent")) {
          choose("B");
          if (change === "A to B to A") choose("A");
        }
        const cleared = change === "same agent clears history";
        if (change.startsWith("same agent")) pushed(2, cleared);
        else latest(2);
        const second = loadOlder();
        expect(apiCall).toHaveBeenCalledTimes(cleared ? 1 : 2);
        const owner = getState().conversation.older;
        if (result === "error") stale.reject(new Error("stale error"));
        else if (result === "unavailable") stale.resolve({ available: false });
        else stale.resolve({ available: true, reading: { status: "page", page: { entries: [{ id: [7] }], next_cursor: { before: 7 } } } });
        await first;
        expect(getState().conversation).toMatchObject({ older: owner, entries: cleared ? [] : [{ id: [2] }], nextCursor: cleared ? null : { before: 2 } });
        expect(getState().request.status.text).toBe("");
        expect(view.scrollTop).toBe(47);
        if (cleared) { await second; return; }
        fresh.resolve({ available: true, reading: { status: "page", page: { history_generation: [2], entries: [{ id: [3] }] } } });
        await second;
        expect(getState().conversation).toMatchObject({ older: null, entries: [{ id: [3] }, { id: [2] }], nextCursor: null });
      });
    }
  }
});

test("a moving latest window retries its new boundary and keeps the intervening entry", async () => {
  resetStore();
  const agent = { cursor: { target: { address: { machine: "home", agent_id: "A" }, execution_id: "A" } },
    terminal: { address: { machine: "home", terminal_id: "A" }, runtime_epoch: "A" },
    lifecycle: { state: "running" }, freshness: "current", reachability: "reachable" };
  dispatch({ type: "catalogue/replace", at: 1, snapshot: undefined, inventory: {
    hubs: { hubs: [{ machine: "home", reachable: true }] }, agents: { agents: [agent] }, terminals: { terminals: [] },
  } });
  choose("A");
  using node = spyOn(dom, "byId").mockReturnValue({ scrollHeight: 200, scrollTop: 22 } as HTMLElement);
  using chat = spyOn(conversation, "renderConversation").mockImplementation(() => {});
  using pane = spyOn(render, "renderPane").mockImplementation(() => {});
  using sidebar = spyOn(render, "renderSidebar").mockImplementation(() => {});
  using status = spyOn(render, "renderStatus").mockImplementation(() => {});
  const stale = Promise.withResolvers<ConversationResult>(), retry = Promise.withResolvers<ConversationResult>();
  using apiCall = spyOn(api, "conversation").mockReturnValueOnce(stale.promise).mockReturnValueOnce(retry.promise);
  const range = (first: number, count = 64) => Array.from({ length: count }, (_, i) => ({ id: [first + i] }));
  const page = (first: number) => ({ history_generation: [1], entries: range(first), next_cursor: { before_offset: first } });
  const latest = (first: number) => frame({ type: "conversation", key: "home:A:A:A:A", reading: { status: "page", page: page(first) } });
  latest(101);
  const first = loadOlder();
  latest(101);
  expect(getState().conversation.older).not.toBeNull();
  latest(102);
  expect(getState().conversation.older).toBeNull();
  const second = loadOlder();
  expect(apiCall.mock.calls.map(([body]) => (body as { cursor: unknown }).cursor)).toEqual([
    { before_offset: 101 }, { before_offset: 102 },
  ]);
  stale.resolve({ available: true, reading: { status: "page", page: page(37) } });
  await first;
  expect(getState().conversation.entries).toEqual(range(102));
  expect(getState().conversation.older).not.toBeNull();
  retry.resolve({ available: true, reading: { status: "page", page: page(38) } });
  await second;
  expect(getState().conversation.entries).toEqual(range(38, 128));
  expect(getState().conversation.nextCursor).toEqual({ before_offset: 38 });
});
