import { onTestFinished } from "bun:test";
import type { Published } from "../../../src/telemetry/process/release.ts";

/** The SHA-256 of the bytes, as hex. */
export function sha256(bytes: string | Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

/**
 * A fake release server of one release of Lander on localhost: it serves the binary and its checksum file, which holds the output of
 * `shasum -a 256` by default and `checksum` when the test gives it. With `held`, the answer for the binary waits until `held` settles.
 * Each other path gets 404. The server stops when the test ends. `release` names the URLs as the latest release of GitHub names them, so
 * `latest` is the answer of GitHub to the read of that release.
 */
export function fakeReleaseServer(version: string, binary: string | Uint8Array, checksum = `${sha256(binary)}  lander-darwin-arm64\n`, held?: Promise<unknown>) {
  const binaryPath = `/download/v${version}/lander-darwin-arm64`;
  const served: Record<string, string | Uint8Array> = { [binaryPath]: binary, [`${binaryPath}.sha256`]: checksum };
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const body = served[path];
      if (path === binaryPath) await held;
      return body === undefined ? new Response("Not Found", { status: 404 }) : new Response(body);
    },
  });
  onTestFinished(() => server.stop(true));
  const base = `http://localhost:${server.port}/download/v${version}`;
  const release: Published = { version, binary: `${base}/lander-darwin-arm64`, checksum: `${base}/lander-darwin-arm64.sha256` };
  return { release, latest: latestAnswer(release) };
}

/** The answer of GitHub to `GET /repos/GClunies/lander/releases/latest` for the release, in the shape that GitHub gave for v0.2.1. */
export function latestAnswer({ version, binary, checksum }: Published) {
  return {
    tag_name: `v${version}`,
    target_commitish: "cb3d595ae4df12c4685d43afb081edf527dfa39a",
    assets: [
      { name: "lander-darwin-arm64", browser_download_url: binary, digest: null },
      { name: "lander-darwin-arm64.sha256", browser_download_url: checksum, digest: null },
    ],
  };
}
