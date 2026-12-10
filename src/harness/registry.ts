import type { HarnessName } from "../core/config/user-file.ts";
import type { HarnessAdapter } from "./contract.ts";

/** An adapter and the name of its harness. Each adapter module exports its own registration. */
type Registration = { readonly harness: HarnessName; readonly adapter: HarnessAdapter };

/** Gives the adapter that registered a harness name. */
export function registry(registrations: readonly Registration[]): (harness: HarnessName) => HarnessAdapter {
  const adapters = new Map(registrations.map(({ harness, adapter }) => [harness, adapter]));
  return (harness) => {
    const adapter = adapters.get(harness);
    if (adapter === undefined) throw new Error(`No adapter registered the harness "${harness}".`);
    return adapter;
  };
}
