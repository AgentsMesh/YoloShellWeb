import type { AppState, ConversationState } from "./appState.js";
import type { Intent } from "./appIntents.js";
import { entryKey } from "./conversationModel.js";

const PARTIAL_NOTE = "Some history is unavailable";

type Latest = Extract<Intent, { type: "conversation/latest" }>;
type OlderAppend = Extract<Intent, { type: "conversation/olderAppend" }>;
type Unavailable = Extract<Intent, { type: "conversation/unavailable" }>;
type ErrorIntent = Extract<Intent, { type: "conversation/error" }>;

function note(partial: string[]): string {
  return partial.length ? PARTIAL_NOTE : "";
}

function page(
  state: AppState,
  entries: ConversationState["entries"],
  nextCursor: ConversationState["nextCursor"],
  partial: string[],
): ConversationState {
  return {
    ...state.conversation,
    entries,
    nextCursor,
    available: true,
    reason: "",
    note: note(partial),
    loaded: true,
  };
}

export function latest(state: AppState, intent: Latest): AppState {
  const generation = intent.historyGeneration ?? null;
  const sameBoundary = generation !== null && generation === state.conversation.historyGeneration &&
    intent.nextCursor !== null && JSON.stringify(intent.nextCursor) === JSON.stringify(state.conversation.nextCursor);
  return {
    ...state,
    conversation: {
      ...page(state, intent.entries, intent.nextCursor, intent.partial),
      historyGeneration: generation,
      older: sameBoundary ? state.conversation.older : null,
    },
  };
}

export function unchanged(state: AppState): AppState {
  return {
    ...state,
    conversation: {
      ...state.conversation,
      available: true,
      loaded: true,
    },
  };
}

export function unavailable(state: AppState, intent: Unavailable): AppState {
  return {
    ...state,
    conversation: {
      ...state.conversation,
      available: false,
      reason: intent.reason,
    },
  };
}

export function failure(state: AppState, intent: ErrorIntent): AppState {
  return {
    ...state,
    conversation: { ...state.conversation, note: intent.message },
  };
}

export function olderStart(state: AppState, request: symbol): AppState {
  return state.conversation.older
    ? state
    : { ...state, conversation: { ...state.conversation, older: request } };
}

export function olderAppend(state: AppState, intent: OlderAppend): AppState {
  const present = new Set(state.conversation.entries.map(entryKey));
  return {
    ...state,
    conversation: {
      ...state.conversation,
      entries: [
        ...intent.entries.filter((entry) => !present.has(entryKey(entry))),
        ...state.conversation.entries,
      ],
      nextCursor: intent.nextCursor,
      note: note(intent.partial),
      loaded: true,
    },
  };
}

export function olderEnd(state: AppState, request: symbol): AppState {
  return state.conversation.older === request
    ? { ...state, conversation: { ...state.conversation, older: null } }
    : state;
}
