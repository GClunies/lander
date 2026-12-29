import { expect, test } from "bun:test";
import { join } from "node:path";
import { checkConfig } from "../../../src/core/config/load.ts";
import { repoWithOrigin, scene, startAgent } from "../scene.ts";

test("with agent.branch_prefix in config.toml, a start makes its branch with the prefix as written, writes it to the agent row, and names it in the first prompt", async () => {
  const { db, starts, control } = await scene('[agent]\nbranch_prefix = "gclunies/"\n');
  const { agent } = await startAgent(control, { kind: "issue", reference: "#14" });
  expect((await Bun.$`git -C ${agent.folder} branch --show-current`.text()).trim()).toBe("gclunies/14");
  expect(db.query("SELECT branch FROM agent").all()).toEqual([{ branch: "gclunies/14" }]);
  expect(starts[0]?.prompt.split("\n")).toContain("The branch of your worktree is `gclunies/14`. Open the PR from that branch.");
  expect(agent.folder.endsWith("/worktrees/data/14")).toBe(true);
});

test("the branch_prefix of the .lander.toml of a Repo wins over agent.branch_prefix of config.toml for that Repo only", async () => {
  const { home, configFile, db, control } = await scene('[agent]\nbranch_prefix = "gclunies/"\n', 'rungs = []\nbranch_prefix = "feat-"\n');
  const web = join(home, "repos", "web");
  await repoWithOrigin(web);
  await Bun.write(join(web, ".lander.toml"), "rungs = []\n");
  await Bun.write(join(web, ".git", "info", "exclude"), ".lander.toml\n");
  const config = await checkConfig(configFile, `${await Bun.file(configFile).text()}\n[[repos]]\npath = "${web}"\n`);
  const both = { ...control, config };
  const data = await startAgent(both, { kind: "issue", reference: "#14" });
  const request = await startAgent(both, { kind: "request", repo: "web", text: "Fix the header" });
  const checkedOut = async ({ agent }: typeof data) => (await Bun.$`git -C ${agent.folder} branch --show-current`.text()).trim();
  expect([await checkedOut(data), await checkedOut(request)]).toEqual(["feat-14", "gclunies/fix-the-header-rs"]);
  expect(db.query("SELECT repo.name AS repo, branch FROM agent JOIN repo ON repo.id = agent.repo_id ORDER BY agent.id").all()).toEqual([
    { repo: "data", branch: "feat-14" },
    { repo: "web", branch: "gclunies/fix-the-header-rs" },
  ]);
});
