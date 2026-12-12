import type { HarnessName } from "../core/config/user-file.ts";
import type { HarnessAdapter } from "./contract.ts";
import type { HarnessSetup } from "./setup.ts";

/** An adapter, the name of its harness, and what Lander knows of the setup of the harness. Each adapter module exports its own registration. */
type Registration = { readonly harness: HarnessName; readonly adapter: HarnessAdapter; readonly setup: HarnessSetup };

/** Gives the registration of a harness name. */
export function registry(registrations: readonly Registration[]): (harness: HarnessName) => Registration {
  const registered = new Map(registrations.map((registration) => [registration.harness, registration]));
  return (harness) => {
    const registration = registered.get(harness);
    if (registration === undefined) throw new Error(`No adapter registered the harness "${harness}".`);
    return registration;
  };
}
