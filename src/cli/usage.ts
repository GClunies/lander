/** The forms of each command of the `lander` binary. */
const forms = {
  board: ["lander"],
  status: ["lander status"],
  guide: ["lander guide", "lander guide config"],
  doctor: ["lander doctor"],
  telemetry: ["lander telemetry", "lander telemetry status", "lander telemetry stop"],
  mission: ["lander mission start <issue>", 'lander mission start --repo <repo> "<text>"', "lander mission start --project <project>", "lander mission start --pr <PR>", "lander mission plan <issue or project>"],
  qa: ["lander qa report <issue> <rung> pass|fail, with the evidence on stdin"],
  review: ["lander review <PR>"],
};

/** The usage of one command, or of each command with no name. */
export function usageOf(command?: keyof typeof forms): string {
  const lines = command === undefined ? Object.values(forms).flat() : forms[command];
  return `Usage: ${lines.join("\n       ")}`;
}
