import type { Database } from "bun:sqlite";
import { z } from "zod";
import type { Config } from "../core/config/load.ts";
import { type Evidence, type QaReport, recordQaReport } from "../core/rungs/qa.ts";
import { rungNames } from "../core/rows.ts";
import { usageOf } from "./usage.ts";

/** One line of the evidence: the command that the QA ran, and its output. */
const evidenceLine = z.strictObject({ command: z.string().trim().min(1), output: z.string() });

const example = '{"command": "curl -fsS https://dev.example.com/health", "output": "ok"}';

function parseLine(line: string, index: number): Evidence {
  try {
    return evidenceLine.parse(JSON.parse(line));
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof z.ZodError)) throw error;
    throw new Error(`Line ${index + 1} of the evidence is not a JSON object with the keys "command" and "output", for example: ${example}`);
  }
}

/** The evidence on stdin: one JSON object on each line that is not empty. A line that does not parse, or no evidence, throws the reason. */
function parseEvidence(text: string): QaReport["evidence"] {
  const [first, ...rest] = text.split("\n").flatMap((line, index) => (line.trim() === "" ? [] : [parseLine(line, index)]));
  if (first === undefined) throw new Error(`The QA report has no evidence. Give each command that the QA ran, and its output, on stdin, one JSON object on each line, for example: ${example}`);
  return [first, ...rest];
}

/**
 * `lander qa report <issue> <rung> pass|fail`: the QA report of the merge commit of the Issue that is live on the rung,
 * with the evidence on stdin. It gives the exit code.
 */
export async function qaReport(db: Database, repos: Config["repos"], args: string[]): Promise<number> {
  const [verb, reference, rungName, result, ...rest] = args;
  const rung = rungNames.find((name) => name === rungName);
  if (verb !== "report" || reference === undefined || rung === undefined || (result !== "pass" && result !== "fail") || rest.length > 0) {
    console.error(usageOf("qa"));
    return 1;
  }
  try {
    const evidence = parseEvidence(await Bun.stdin.text());
    const { key, commit } = recordQaReport(db, { reference, rung, result, evidence }, repos, Date.now());
    const commands = evidence.length === 1 ? "1 command" : `${evidence.length} commands`;
    console.log(`QA ${result === "pass" ? "passed" : "failed"} on ${rung} for the merge commit ${commit.slice(0, 7)} of ${key}, with the evidence of ${commands}.`);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
