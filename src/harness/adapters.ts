import type { HarnessName } from "../core/config/user-file.ts";
import { registration as claude } from "./claude/index.ts";
import type { HarnessAdapter } from "./contract.ts";
import { registration as flywheel } from "./flywheel/index.ts";
import { registration as openai } from "./openai/index.ts";
import { registry } from "./registry.ts";
import type { HarnessSetup } from "./setup.ts";

/** Each adapter module adds its registration to this list. */
const registered = registry([flywheel, claude, openai]);

/** Gives the adapter of a harness name. */
export const adapterFor = (harness: HarnessName): HarnessAdapter => registered(harness).adapter;

/** Gives what the setup knows of a harness: the options of its commands, and the shared skill folders that it reads. */
export const setupFor = (harness: HarnessName): HarnessSetup => registered(harness).setup;
