/** The arguments of a command that changes one thing: its reference, and the value of each flag that is given, in the order of the command line. */
type Referenced<Flag extends string> = { reference: string; flags: Map<Flag, string> };

/**
 * The reference of the arguments and its flags of `names`, each with a value. Gives undefined for no reference, a flag that is not one of
 * `names`, a flag given twice, and a flag with no value.
 */
export function parseReferenced<Flag extends string>(args: readonly string[], names: readonly Flag[]): Referenced<Flag> | undefined {
  const [reference, ...rest] = args;
  if (reference === undefined || reference.startsWith("--")) return undefined;
  const flags = new Map<Flag, string>();
  for (let at = 0; at < rest.length; at += 2) {
    const flag = names.find((name) => name === rest[at]);
    const value = rest[at + 1];
    if (flag === undefined || value === undefined || flags.has(flag)) return undefined;
    flags.set(flag, value);
  }
  return { reference, flags };
}

/** The text of the file of `--body-file`, or of stdin for `-`. A file that does not exist throws the reason. */
export async function bodyOf(path: string): Promise<string> {
  if (path === "-") return Bun.stdin.text();
  const file = Bun.file(path);
  if (!(await file.exists())) throw new Error(`There is no file ${path} for --body-file.`);
  return file.text();
}
