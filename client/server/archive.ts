import { HubError } from "../../sdk/src/hub.ts";
import { HubTimeoutError } from "../../sdk/src/hubWire";
import { live } from "./archiveSource";
import { lookup, type ArchiveOps } from "./archiveList";
import { ApiError } from "./errors";
import { record, uuid } from "./validate";

export { listArchive, type ArchiveOps } from "./archiveList";

const MAX_HISTORY = 4 * 1024 * 1024;
const MAX_ENCODED = Math.ceil((MAX_HISTORY * 4) / 3) + 8;

export type ArchivedHistory = {
  data: Uint8Array;
  fromSequence: number;
  nextSequence: number;
  truncated: boolean;
};

function number(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ApiError(502, `The machine returned an invalid ${field}`);
  }
  return value;
}

function failure(error: unknown, finished: boolean): never {
  if (error instanceof HubTimeoutError) {
    throw new ApiError(504, "The machine did not return session output in time");
  }
  if (error instanceof HubError) {
    const code = (error.data as { code?: unknown } | null)?.code;
    if (error.code === -32601 || code === "unsupported") {
      throw new ApiError(409, "This Hub does not support reading retained session output.");
    }
    if (code === "unauthorized") throw new ApiError(403, "Reading output requires TerminalRead access to this machine.");
    if (code === "not_found") throw new ApiError(404, "Retained output is unavailable for this runtime.");
    if (code === "conflict" && finished) {
      throw new ApiError(409, "Output is unavailable for this finished runtime. It may still be finalizing, or its Hub may require an update.");
    }
    if (code === "conflict" || code === "target_mismatch") throw new ApiError(409, "The selected runtime changed. Refresh History.");
    if (error.code === -32602) throw new ApiError(400, "Invalid archive history request");
    throw new ApiError(502, "The machine could not read the retained output");
  }
  if (error instanceof ApiError) throw error;
  throw new ApiError(502, "The machine did not return archive history");
}

/** Read retained output for one exact runtime epoch. */
export async function readArchivedHistory(
  body: Record<string, unknown>,
  ops: ArchiveOps = live,
): Promise<ArchivedHistory> {
  const item = record(body);
  const machine = lookup(item.machine, ops);
  const terminalId = uuid(item.terminal_id);
  const runtimeEpoch = uuid(item.runtime_epoch);
  const requested = item.max_bytes;
  if (
    requested !== undefined &&
    (typeof requested !== "number" || !Number.isSafeInteger(requested) || requested < 1)
  ) {
    throw new ApiError(400, "Invalid history size");
  }
  const maxBytes =
    typeof requested === "number" ? Math.min(requested, MAX_HISTORY) : undefined;
  let reply: unknown;
  try {
    reply = await ops.history(machine.hub, {
      schema_version: 1,
      target: {
        address: { hub_id: machine.hub, terminal_id: terminalId },
        runtime_epoch: runtimeEpoch,
      },
      ...(maxBytes === undefined ? {} : { max_bytes: maxBytes }),
    });
  } catch (error) {
    failure(error, body.finished === true);
  }
  const history = (reply as { history?: Record<string, unknown> } | null)?.history;
  if (!history || typeof history.data !== "string" || history.data.length > MAX_ENCODED) {
    throw new ApiError(502, "The machine returned no archive history");
  }
  const data = Buffer.from(history.data, "base64");
  if (data.byteLength > MAX_HISTORY) {
    throw new ApiError(502, "The machine returned too much archive history");
  }
  return {
    data,
    fromSequence: number(history.from_sequence, "history start"),
    nextSequence: number(history.next_sequence, "history end"),
    truncated: history.truncated === true,
  };
}
