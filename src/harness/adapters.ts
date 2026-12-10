import { registration as claude } from "./claude/index.ts";
import { registration as flywheel } from "./flywheel/index.ts";
import { registration as openai } from "./openai/index.ts";
import { registry } from "./registry.ts";

/** Gives the adapter of a harness name. Each adapter module adds its registration to this list. */
export const adapterFor = registry([flywheel, claude, openai]);
