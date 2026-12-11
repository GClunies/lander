import { z } from "zod";
import { type SharedSkill, sharedSkills } from "../core/config/skills.ts";
import type { AbsolutePath } from "../core/config/user-file.ts";
import { doctorFindings, type Findings } from "./doctor.ts";
import { connectGitHub, ghToken, ownerAndName } from "./github.ts";
import { connectLinear, linearToken } from "./tracker/linear.ts";

/**
 * What the setup reads to give the options of its questions: the shared skills, the GitHub repositories of the git remotes of a folder,
 * the labels of GitHub repositories, the Linear teams of the sign-in of the user, and after the write the findings of `lander doctor`.
 * No source calls a harness.
 */
export type SetupSources = {
  skills(repos: readonly { readonly name: string; readonly path: AbsolutePath }[]): Promise<SharedSkill[]>;
  remotes(folder: AbsolutePath): Promise<string[]>;
  labels(repositories: readonly string[]): Promise<string[]>;
  teams(): Promise<string[]>;
  doctor(): Promise<Findings>;
};

/** The GitHub repository of the URL of a git remote, as "owner/name", for the https, ssh, and scp forms of git. */
export function githubRepositoryOf(url: string): string | undefined {
  const [, owner, name] = /^(?:https:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim()) ?? [];
  return owner === undefined || name === undefined ? undefined : `${owner}/${name}`;
}

/** The GitHub repositories of the git remotes of the folder. `git config` exits with 1 when the folder has no remote. */
async function remotesOf(folder: AbsolutePath): Promise<string[]> {
  const run = Bun.spawn(["git", "-C", folder, "config", "--get-regexp", "^remote\\..*\\.url$"], { stdout: "pipe", stderr: "pipe" });
  const [output, errors, code] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
  if (code === 1) return [];
  if (code !== 0) throw new Error(`git in ${folder} exited with code ${code}: ${errors.trim()}`);
  // Each line is the key of a remote and its URL, for example "remote.origin.url git@github.com:acme/data.git".
  const urls = output.split("\n").flatMap((entry) => (entry.includes(" ") ? [entry.slice(entry.indexOf(" ") + 1)] : []));
  return [...new Set(urls.flatMap((url) => githubRepositoryOf(url) ?? []))].sort();
}

const labelList = z.array(z.object({ name: z.string() }));
const teamList = z.object({ teams: z.object({ nodes: z.array(z.object({ key: z.string() })) }) });

/** The sources of the setup on the Mac of the user, with the sign-in of gh for GitHub and of the linear CLI for Linear. */
export function setupSources(home: string): SetupSources {
  const github = connectGitHub(ghToken, fetch, Date.now);
  const linear = connectLinear(linearToken, Date.now);
  return {
    skills: (repos) => sharedSkills(home, repos),
    remotes: remotesOf,
    async labels(repositories) {
      const lists = await Promise.all(
        repositories.map((repository) => {
          const { owner, name } = ownerAndName(repository);
          return github.get(`/repos/${owner}/${name}/labels?per_page=100`, labelList);
        }),
      );
      return [...new Set(lists.flat().map(({ name }) => name))].sort();
    },
    teams: async () => (await linear.graphql("query { teams(first: 250) { nodes { key } } }", {}, teamList)).teams.nodes.map(({ key }) => key).sort(),
    doctor: () => doctorFindings(),
  };
}
