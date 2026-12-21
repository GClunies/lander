import { afterAll, expect, test } from "bun:test";
import { connectWriters } from "../../../src/telemetry/tracker/write.ts";
import { fakeGitHub } from "../fake-github.ts";
import { fakeLinear, noLinear } from "./fake-linear.ts";
import { trackerIssue } from "./model.ts";

/** The name of the operation of a GraphQL query or mutation, for example `deleteIssue`. */
const operation = (query: string) => /\) \{ (\w+)\(/.exec(query)?.[1] ?? "";

/** The call of a mutation with the value of each variable in its place, for example `deleteIssue(input: { issueId: "I_12" })`. */
function called(request: string, query: string): string {
  const variables: Record<string, unknown> = JSON.parse(request.slice("POST /graphql ".length));
  const call = /^mutation \([^)]*\) \{ (\w+\([^)]*\))/.exec(query)?.[1] ?? query;
  return call.replace(/\$(\w+)/g, (_, name: string) => JSON.stringify(variables[name]));
}

/** A page of the connection that a read of links gives under the aliases `node` and `links`, with the cursor of the next page. */
const page = (nodes: unknown[], next: string | null = null) => ({ data: { node: { links: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes } } } });

/** A GitHub Issue as a read of links gives it. */
const githubLinked = (number: number, state: "OPEN" | "CLOSED", repository = "acme/data") => ({ id: `I_${number}`, number, state, repository: { nameWithOwner: repository } });

/** What GitHub gives for a node that it does not have. */
const githubGone = (id: string) => ({ data: { node: null }, errors: [{ type: "NOT_FOUND", path: ["node"], message: `Could not resolve to a node with the global id of '${id}'.` }] });

test("the links of a GitHub Issue or Project are each connection to its last page with the key, the repository, and the state of each Issue, and a node that GitHub does not have, also on a later page, gives none", async () => {
  const queries: string[] = [];
  const { github } = fakeGitHub((request, query) => {
    queries.push(query);
    const variables = JSON.parse(request.slice("POST /graphql ".length));
    if (variables.id.endsWith("gone")) return githubGone(variables.id);
    if (query.includes("parent {")) return { data: { node: { parent: githubLinked(1, "OPEN") } } };
    const connection = /links: (\w+)\(/.exec(query)?.[1];
    // GitHub deleted the Issue I_late after the first read of its links.
    if (variables.id === "I_late" && connection !== "blockedBy") return githubGone(variables.id);
    if (connection === "blockedBy") return variables.after === null ? page([githubLinked(2, "OPEN")], "C1") : page([githubLinked(3, "CLOSED", "acme/web")]);
    if (connection === "blocking") return page([githubLinked(4, "OPEN")]);
    if (connection === "subIssues") return page([githubLinked(5, "CLOSED")]);
    // An item of a draft or of a PR has no fields of an Issue, and GitHub gives no content for an item that the user cannot see.
    if (connection === "items") return page([{ content: githubLinked(6, "OPEN") }, { content: {} }, { content: null }]);
    return undefined;
  });
  const writer = connectWriters(github, noLinear).github;
  expect(await writer.links({ kind: "issue", id: "I_12" })).toEqual([
    { kind: "blocker", id: "I_2", key: "#2", source: "acme/data", open: true },
    { kind: "blocker", id: "I_3", key: "#3", source: "acme/web", open: false },
    { kind: "blocking", id: "I_4", key: "#4", source: "acme/data", open: true },
    { kind: "parent", id: "I_1", key: "#1", source: "acme/data", open: true },
    { kind: "child", id: "I_5", key: "#5", source: "acme/data", open: false },
  ]);
  expect(await writer.links({ kind: "project", id: "PVT_1" })).toEqual([{ kind: "member", id: "I_6", key: "#6", source: "acme/data", open: true }]);
  expect(await writer.links({ kind: "issue", id: "I_gone" })).toBeNull();
  expect(await writer.links({ kind: "project", id: "PVT_gone" })).toBeNull();
  expect(await writer.links({ kind: "issue", id: "I_late" })).toBeNull();
  expect(queries.filter((query) => query.includes("links:")).every((query) => query.includes("(first: 100, after: $after)"))).toBe(true);
});

test("a GitHub delete and a parent go out as their mutations, with the IDs in their places", async () => {
  const calls: string[] = [];
  const { github } = fakeGitHub((request, query) => {
    if (!query.startsWith("mutation")) return undefined;
    calls.push(called(request, query));
    return { data: { [operation(query)]: { clientMutationId: null } } };
  });
  const writer = connectWriters(github, noLinear).github;
  await writer.remove({ kind: "issue", id: "I_12" });
  await writer.remove({ kind: "project", id: "PVT_1" });
  const issue = trackerIssue("github", { source_id: "I_5", key: "#5", parent: "I_12" });
  await writer.send(issue, { field: "parent", kind: "set", value: { id: "I_1", key: "#1" } });
  await writer.send(issue, { field: "parent", kind: "set", value: null });
  expect(calls).toEqual([
    'deleteIssue(input: { issueId: "I_12" })',
    'deleteProjectV2(input: { projectId: "PVT_1" })',
    // A new parent replaces the parent that the Issue has, and no parent removes the Issue from the parent that it has now.
    'addSubIssue(input: { issueId: "I_1", subIssueId: "I_5", replaceParent: true })',
    'removeSubIssue(input: { issueId: "I_12", subIssueId: "I_5" })',
  ]);
});

test("the links of a Linear Issue or Project are each connection to its last page with the key, the team, and the state of each Issue, and a target in the trash or that Linear does not have gives none", async () => {
  const queries: string[] = [];
  const linked = (number: number, type: string, team = "DATA") => ({ id: `lin-${number}`, identifier: `${team}-${number}`, state: { type }, team: { key: team } });
  const fake = fakeLinear((request, query) => {
    queries.push(query);
    const variables = JSON.parse(request.slice("POST /graphql ".length));
    if (query.includes("found:")) {
      if (variables.id === "gone") return { data: { found: { nodes: [] } } };
      const trashed = variables.id === "trashed" ? true : null;
      return { data: { found: { nodes: [query.includes("issues(") ? { trashed, parent: linked(1, "started") } : { trashed }] } } };
    }
    const connection = /links: (\w+)\(/.exec(query)?.[1];
    if (connection === "inverseRelations")
      return variables.after === null ? page([{ type: "blocks", linked: linked(2, "started") }], "C1") : page([{ type: "related", linked: linked(3, "started") }, { type: "blocks", linked: linked(3, "canceled", "WEB") }]);
    if (connection === "relations") return page([{ type: "blocks", linked: linked(4, "started") }]);
    if (connection === "children") return page([linked(5, "completed")]);
    if (connection === "issues") return page([linked(6, "started")]);
    return undefined;
  });
  afterAll(() => fake.stop());
  const writer = connectWriters(fakeGitHub(() => undefined).github, fake.linear).linear;
  expect(await writer.links({ kind: "issue", id: "lin-12" })).toEqual([
    { kind: "blocker", id: "lin-2", key: "DATA-2", source: "DATA", open: true },
    { kind: "blocker", id: "lin-3", key: "WEB-3", source: "WEB", open: false },
    { kind: "blocking", id: "lin-4", key: "DATA-4", source: "DATA", open: true },
    { kind: "parent", id: "lin-1", key: "DATA-1", source: "DATA", open: true },
    { kind: "child", id: "lin-5", key: "DATA-5", source: "DATA", open: false },
  ]);
  expect(await writer.links({ kind: "project", id: "lp1" })).toEqual([{ kind: "member", id: "lin-6", key: "DATA-6", source: "DATA", open: true }]);
  for (const kind of ["issue", "project"] as const) {
    expect(await writer.links({ kind, id: "gone" })).toBeNull();
    expect(await writer.links({ kind, id: "trashed" })).toBeNull();
  }
  expect(queries.filter((query) => query.includes("links:")).every((query) => query.includes("(first: 100, after: $after)"))).toBe(true);
});

test("a Linear delete and a parent go out as their mutations, with the IDs in their places, and the delete of an Issue moves it to the trash", async () => {
  const calls: string[] = [];
  const fake = fakeLinear((request, query) => {
    calls.push(called(request, query));
    return { data: { [operation(query)]: { success: true } } };
  });
  afterAll(() => fake.stop());
  const writer = connectWriters(fakeGitHub(() => undefined).github, fake.linear).linear;
  await writer.remove({ kind: "issue", id: "lin-12" });
  await writer.remove({ kind: "project", id: "lp1" });
  const issue = trackerIssue("linear", { source_id: "lin-5", key: "DATA-5", parent: "lin-12" });
  await writer.send(issue, { field: "parent", kind: "set", value: { id: "lin-1", key: "DATA-1" } });
  await writer.send(issue, { field: "parent", kind: "set", value: null });
  // `issueDelete` with no `permanentlyDelete` moves the Issue to the trash.
  expect(calls).toEqual(['issueDelete(id: "lin-12")', 'projectDelete(id: "lp1")', 'issueUpdate(id: "lin-5", input: { parentId: "lin-1" })', 'issueUpdate(id: "lin-5", input: { parentId: null })']);
});
