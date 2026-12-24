import { open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Published } from "./release.ts";

/** The text of an error, on one line. */
function oneLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s*\n\s*/g, " ");
}

/** An install that failed. Its message is one line that says what failed, and that the installed binary did not change. */
export class NotInstalled extends Error {
  constructor({ version }: Published, problem: string) {
    super(`Lander ${version} did not install: ${problem}. The installed binary did not change.`);
  }
}

/** Runs `step`, and turns its error into NotInstalled with the problem and the error. */
async function attempt<T>(release: Published, problem: string, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    throw error instanceof NotInstalled ? error : new NotInstalled(release, `${problem}: ${oneLine(error)}`);
  }
}

/** The body of the answer at the URL. A network failure, an abort of `signal`, or an answer that is not 2xx throws NotInstalled. */
async function download(release: Published, url: string, signal: AbortSignal | undefined): Promise<ReadableStream<Uint8Array>> {
  const response = await attempt(release, `the download of ${url} failed`, () => fetch(url, { signal: signal ?? null }));
  if (!response.ok || response.body === null) throw new NotInstalled(release, `the download of ${url} got the HTTP status ${response.status}`);
  return response.body;
}

/**
 * Installs the binary of the release over the binary at the path `installed`. It downloads the checksum, and then streams the binary
 * into a temp file that it creates in the folder of `installed`, so the rename is on one file system, and hashes each chunk. Only when
 * the SHA-256 of the bytes is the checksum, it sets the mode 0o755 and renames the file over `installed`. A rename replaces the file
 * whole, so a binary that runs from `installed` keeps its old file. The temp file must not exist yet, so the install never writes through
 * an entry that it did not create. A failed download, an abort of `signal`, a checksum that does not match, or a failed write or rename
 * leaves `installed` as it was, removes the temp file, and throws NotInstalled.
 */
export async function install(release: Published, installed: string, signal?: AbortSignal): Promise<void> {
  const checksum = await download(release, release.checksum, signal);
  // The checksum file holds the output of `shasum -a 256`: the hash, two spaces, and the name of the file.
  const text = await attempt(release, `the download of ${release.checksum} failed`, () => new Response(checksum).text());
  const expected = /^([0-9a-f]{64})\s/.exec(text)?.[1];
  if (expected === undefined) throw new NotInstalled(release, `${release.checksum} holds no SHA-256 checksum`);
  const binary = (await download(release, release.binary, signal)).getReader();
  const temp = join(dirname(installed), `.lander-upgrade-${process.pid}`);
  const write = `the write of ${installed} failed`;
  const file = await attempt(release, write, () => open(temp, "wx", 0o700)).catch(async (error: unknown) => {
    await binary.cancel().catch(() => undefined);
    throw error;
  });
  const read = () => attempt(release, `the download of ${release.binary} failed`, () => binary.read());
  try {
    const hash = new Bun.CryptoHasher("sha256");
    for (let chunk = await read(); !chunk.done; chunk = await read()) {
      const bytes = chunk.value;
      hash.update(bytes);
      await attempt(release, write, () => file.write(bytes));
    }
    if (hash.digest("hex") !== expected) throw new NotInstalled(release, "its checksum does not match");
    await attempt(release, write, async () => {
      await file.chmod(0o755);
      await file.close();
      signal?.throwIfAborted();
      await rename(temp, installed);
    });
  } catch (error) {
    // A cleanup that fails keeps the one line of the failure of the install.
    await Promise.allSettled([binary.cancel(), file.close()]);
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
