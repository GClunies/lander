/**
 * Puts made-up values in place of each private ID in the text of a Linear recording: each UUID, each Issue ID of the
 * team, and each GitHub PR link with its attachment data. The made-up values keep the order of the real ones, and one real value always gets
 * the same made-up value, so each link between two records stays.
 */
export function pseudonyms(text: string, team: string): string {
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
  const issue = new RegExp(`\\b${team}-(\\d+)\\b`, "g");
  const pull = /github\.com\/[\w.-]+\/([\w.-]+)\/pull\/(\d+)/g;
  const attachment = /"repoLogin": "[^"]+",(\s*"repoName": "[^"]+",\s*"number": )(\d+)/g;

  const uuids = ranks([...text.matchAll(uuid)].map(([found]) => found).sort());
  const issues = ranks([...text.matchAll(issue)].map(([, number = ""]) => Number(number)).sort((a, b) => a - b));
  const pulls = ranks([...text.matchAll(pull)].map(([, , number = ""]) => Number(number)).sort((a, b) => a - b));

  return text
    .replace(uuid, (found) => `00000000-0000-4000-8000-${String(uuids.get(found)).padStart(12, "0")}`)
    .replace(issue, (_, number: string) => `${team}-${100 + (issues.get(Number(number)) ?? 0)}`)
    .replace(pull, (_, repo: string, number: string) => `github.com/acme/${repo}/pull/${1000 + (pulls.get(Number(number)) ?? 0)}`)
    .replace(attachment, (_, between: string, number: string) => `"repoLogin": "acme",${between}${1000 + (pulls.get(Number(number)) ?? 0)}`);
}

/** The place of each distinct value in a sorted list, from 1. */
function ranks<T>(sorted: readonly T[]): Map<T, number> {
  return new Map([...new Set(sorted)].map((value, index) => [value, index + 1]));
}
