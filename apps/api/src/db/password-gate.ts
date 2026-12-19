import { AsyncLocalStorage } from "node:async_hooks";
import type { Role } from "@dravya/shared";
import { HttpError } from "../http/errors.ts";
import type { DbClient } from "./types.ts";

/**
 * The temporary-password gate of one protected request. It starts `pending`; the first transaction the request opens
 * reads `must_change_password` right after binding the session and settles it as `passed` or `blocked`.
 */
export type PasswordGate = { userId: string; role: Role; state: "pending" | "passed" | "blocked" };

const gates = new AsyncLocalStorage<PasswordGate>();

export function runWithPasswordGate<T>(gate: PasswordGate, fn: () => T): T {
  return gates.run(gate, fn);
}

/** The current request's gate until it has passed. */
export function unpassedPasswordGate(): PasswordGate | undefined {
  const gate = gates.getStore();
  return gate && gate.state !== "passed" ? gate : undefined;
}

/** Runs inside a transaction whose session is already bound; throws 403 PASSWORD_CHANGE_REQUIRED for a blocked user. */
export async function enforcePasswordGate(client: DbClient): Promise<void> {
  const gate = gates.getStore();
  if (!gate || gate.state === "passed") return;
  if (gate.state === "pending") {
    const { rows } = await client.query<{ must_change_password: boolean }>(
      "SELECT must_change_password FROM public.users WHERE id = $1",
      [gate.userId],
    );
    gate.state = (rows[0]?.must_change_password ?? true) ? "blocked" : "passed";
  }
  if (gate.state === "blocked") throw new HttpError(403, "PASSWORD_CHANGE_REQUIRED");
}
