import { ApiError } from "./errors";
import { hubFor, machineFor } from "./machineHandles";
import { uuid } from "./validate";

export type Address = { hub_id: string; terminal_id: string };

/** Machines are exhausted in handle order. Only the current origin needs a Hub cursor. */
export function archiveCursor(scope: string | undefined, origin: string, after: Address | null): string {
  return [scope ?? "", origin, after && machineFor(after.hub_id), after?.terminal_id].join(".");
}

export function resumeArchive(cursor: string, scope?: string): { origin: string; after: Address | null } {
  const parts = cursor.split(".");
  if (parts.length !== 4 || parts[0] !== (scope ?? "") || Boolean(parts[2]) !== Boolean(parts[3])) {
    throw new ApiError(400, "Invalid session history cursor");
  }
  const origin = uuid(parts[1]);
  if (scope && origin !== scope) throw new ApiError(400, "Invalid session history scope");
  return { origin, after: parts[2] ? { hub_id: hubFor(uuid(parts[2])), terminal_id: uuid(parts[3]) } : null };
}

export function nextAddress(value: unknown, after: Address | null): Address | null {
  if (value == null) return null;
  const address = value as Partial<Address>;
  if (typeof address.hub_id !== "string" || typeof address.terminal_id !== "string" ||
    (after && (address.hub_id < after.hub_id ||
      (address.hub_id === after.hub_id && address.terminal_id <= after.terminal_id)))) {
    throw new ApiError(502, "The machine returned an invalid session history cursor");
  }
  return { hub_id: uuid(address.hub_id), terminal_id: uuid(address.terminal_id) };
}
