/**
 * The identity of this binary: its build and its version. `scripts/build.ts` replaces this module.
 *
 * The build is a hash of the version and of the sources, so two binaries of the same code and version have the same build. Telemetry writes its build on its socket, and
 * the board compares it with its own build.
 *
 * The version of a binary of a release is its release version, for example `0.1.0`. Each other build has the version `source`.
 */
export const build: string = "source";
export const version: string = "source";
