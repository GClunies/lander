import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkConfig } from "../../src/core/config/load.ts";
import { openDatabase } from "../../src/core/database.ts";
import type { HarnessAdapter } from "../../src/harness/contract.ts";
import type { Control } from "../../src/telemetry/mission.ts";
import { fakeHarness } from "../harness/fake.ts";

type StartRequest = Parameters<HarnessAdapter["start"]>[0];

/**
 * A home folder with the Git repo `repos/data` and its `.lander.toml`, a config with that Repo and the TOML of the test, and a database with the Repo
 * and the Issue #14. The harness of each mission is the fake, and `starts` holds each request that it got.
 */
export async function scene(toml = "", landerToml = "rungs = []\n") {
  const home = await mkdtemp(join(tmpdir(), "lander-home-"));
  const repo = join(home, "repos", "data");
  await Bun.$`git init -q ${repo}`;
  await Bun.$`git -C ${repo} -c user.name=lander -c user.email=lander@example.invalid commit -q --allow-empty -m init`;
  await Bun.write(join(repo, ".lander.toml"), landerToml);
  const config = await checkConfig(join(home, ".config", "lander", "config.toml"), `${toml}\n[[repos]]\npath = "${repo}"\n`);
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'i14', '#14', 'Mission for one payload', '## Acceptance criteria\n\n- [ ] A start writes one mission row.', 'https://github.com/acme/data/issues/14', 'open');
  `);
  const fake = fakeHarness();
  const starts: StartRequest[] = [];
  const adapter: HarnessAdapter = {
    ...fake,
    start: (request) => {
      starts.push(request);
      return fake.start(request);
    },
  };
  const control: Control = { db, config, home, adapterFor: () => adapter, faultsOf: async () => [], now: () => 1_000 };
  return { home, repo, db, fake, starts, control };
}
