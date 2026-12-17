/** The forms of each command of the `lander` binary. */
const forms = {
  board: ["lander"],
  status: ["lander status"],
  guide: ["lander guide", "lander guide config"],
  doctor: ["lander doctor"],
  telemetry: ["lander telemetry", "lander telemetry status", "lander telemetry stop"],
  start: ["lander start <issue>", 'lander start --repo <repo> "<text>"', "lander start --project <project>", "lander start --pr <PR>"],
  plan: ["lander plan <issue or project>"],
  qa: ["lander qa report <issue> <rung> pass|fail, with the evidence on stdin"],
  review: ["lander review <PR>"],
};

/** The usage of one command, or of each command with no name. */
export function usageOf(command?: keyof typeof forms): string {
  const lines = command === undefined ? Object.values(forms).flat() : forms[command];
  return `Usage: ${lines.join("\n       ")}`;
}
