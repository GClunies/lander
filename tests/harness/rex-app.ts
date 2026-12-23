import { existsSync } from "node:fs";

/**
 * Whether this Mac has Rex.app with its rex. Each Lander process always looks for rex in /Applications, so a test that needs a process with
 * no rex anywhere runs only on a Mac with no Rex.app, as in CI.
 */
export const rexAppHere = existsSync("/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex");
