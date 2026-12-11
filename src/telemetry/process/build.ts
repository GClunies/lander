/**
 * The build of this binary. `scripts/build.ts` replaces this module with a hash of the sources, so two binaries of the same code have
 * the same build. Telemetry writes its build on its socket, and the board compares it with its own build.
 */
export const build: string = "source";
