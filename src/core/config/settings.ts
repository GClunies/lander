import { patch, stringify } from "@decimalturn/toml-patch";
import { type At, ConfigError, type Field, isTable } from "./field.ts";
import { checkConfig, readText, readToml } from "./load.ts";
import { userFile } from "./user-file.ts";

/**
 * A part of the typed definition: a table has `fields`, a table for each harness has `items`, and a key with a fixed set of
 * values has `options`. A table with `fields` and `item` also holds named tables of the shape `item`, for example `[gates."crexi/*"]`.
 */
type Definition = Field<unknown> & {
  fields?: Record<string, Definition>;
  items?: Record<string, Definition>;
  item?: Definition;
  options?: readonly (string | boolean)[];
};

/**
 * One key of `config.toml` in the config menu. `text` is the value in the file, or else the default: a string as it is,
 * and another value as TOML, for example `[{ path = "~/repos/data" }]`. An empty text is no value. `options` is the
 * fixed set of values of the key, and the empty option gives the key no value.
 */
export type Setting = { key: string; path: string[]; field: Definition; text: string; isDefault: boolean; options: string[] };

// No trailing comma in a new inline table keeps the file TOML 1.0, and the file ends with one newline.
const format = { trailingComma: false, trailingNewline: 1 };

/** A key of TOML: a bare key, or a key in quotes, for example "crexi/*". */
function keyText(key: string): string {
  return /^[\w-]+$/.test(key) ? key : JSON.stringify(key);
}

/** A value as TOML, for example `[{ path = "~/repos/data" }]`. */
export function toml(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(toml).join(", ")}]`;
  if (!isTable(value)) return typeof value === "string" ? JSON.stringify(value) : String(value);
  const pairs = Object.entries(value).map(([key, inner]) => `${keyText(key)} = ${toml(inner)}`);
  return pairs.length === 0 ? "{}" : `{ ${pairs.join(", ")} }`;
}

/** The settings of each key of the definition, with the values of the TOML table. The named tables come after the fixed keys, in the order of the file. */
function settingsIn(node: Definition, value: unknown, path: string[]): Setting[] {
  const inner = (key: string) => (isTable(value) ? value[key] : undefined);
  const { fields, items, item } = node;
  if (items !== undefined) return Object.entries(items).flatMap(([key, field]) => settingsIn(field, inner(key), [...path, key]));
  if (fields !== undefined) {
    const own = Object.entries(fields).flatMap(([key, field]) => settingsIn(field, inner(key), [...path, key]));
    if (item === undefined || !isTable(value)) return own;
    const named = Object.keys(value).filter((key) => !Object.hasOwn(fields, key));
    return [...own, ...named.flatMap((key) => settingsIn(item, inner(key), [...path, key]))];
  }
  const key = path.map(keyText).join(".");
  // Lander starts with the defaults when config.toml does not exist, so each key has a default or can have no value.
  const fallback = node.parse(undefined, { file: "config.toml", key });
  const shown = value ?? fallback;
  const text = shown === undefined ? "" : typeof shown === "string" ? shown : toml(shown);
  const options = node.options === undefined ? [] : [...node.options.map(String), ...(fallback === undefined ? [""] : [])];
  return [{ key, path, field: node, text, isDefault: value === undefined, options }];
}

/** The settings of `config.toml`, in the order of the definition. A file that fails the check of the loader throws its ConfigError. */
export async function readSettings(file: string): Promise<Setting[]> {
  const text = await readText(file);
  await checkConfig(file, text);
  return settingsIn(userFile, readToml(file, text), []);
}

/** True when the check of the key takes the text as a string. */
function takesText(field: Definition, text: string): boolean {
  const at: At = { file: "config.toml", key: "" };
  try {
    field.parse(text, at);
    return true;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return false;
  }
}

/** A value of a key of a TOML file. */
type TomlValue = string | number | boolean | Date | readonly TomlValue[] | { readonly [key: string]: TomlValue };

function isTomlValue(value: unknown): value is TomlValue {
  if (Array.isArray(value)) return value.every(isTomlValue);
  if (isTable(value)) return Object.values(value).every(isTomlValue);
  return ["string", "number", "boolean"].includes(typeof value) || value instanceof Date;
}

/** The text as a TOML value, for example `40`, or undefined when the text is not a TOML value. */
function tomlValue(text: string): TomlValue | undefined {
  try {
    const parsed = Bun.TOML.parse(`value = ${text}`);
    const value = isTable(parsed) ? parsed.value : undefined;
    return isTomlValue(value) ? value : undefined;
  } catch (error) {
    if (!(error instanceof BuildMessage)) throw error;
    return undefined;
  }
}

/** The value of a text for the key: the text as a string when the check of the key takes a string, and else as a TOML value, for example `40`. An empty text is no value. */
function valueOf(field: Definition, text: string): TomlValue | undefined {
  return text === "" ? undefined : takesText(field, text) ? text : (tomlValue(text) ?? text);
}

/** The reason that the check of the loader gives for the text of the key, or undefined when the key takes the text. A text works as in `changeSetting`. */
export function checkText(setting: Setting, text: string): string | undefined {
  try {
    setting.field.parse(valueOf(setting.field, text), { file: "config.toml", key: setting.key });
    return undefined;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return error.message;
  }
}

/** The TOML table with the value at the path. The value undefined removes the key at the path. */
function withValue(toml: unknown, [key = "", ...rest]: string[], value: unknown): Record<string, unknown> {
  const table = isTable(toml) ? toml : {};
  if (rest.length > 0) return { ...table, [key]: withValue(table[key], rest, value) };
  if (value !== undefined) return { ...table, [key]: value };
  return Object.fromEntries(Object.entries(table).filter(([other]) => other !== key));
}

/** The TOML table with each text in place of the value of its key. A key that the table does not have stays out. */
function withTexts(toml: unknown, texts: ReadonlyMap<string, string>): Record<string, unknown> {
  const settings = settingsIn(userFile, toml, []);
  return [...texts].reduce<Record<string, unknown>>((table, [key, text]) => {
    const setting = settings.find((s) => s.key === key);
    return setting === undefined ? table : withValue(table, setting.path, valueOf(setting.field, text));
  }, isTable(toml) ? toml : {});
}

/**
 * The text of `config.toml` with the values of `next`, with the comments and the order of the file. toml-patch writes a new table of a
 * table, for example [harness.claude], above the first line of the file, or after an empty [harness]. So each new table of a table goes
 * after the end of the file as a section of its own.
 */
function patched(old: string, before: unknown, next: Record<string, unknown>): string {
  const added: { header: string; table: Record<string, unknown> }[] = [];
  const kept = Object.entries(next).flatMap(([top, value]): [string, unknown][] => {
    const parent = isTable(before) ? before[top] : undefined;
    if (!isTable(value)) return [[top, value]];
    const inner = Object.entries(value).filter(([sub, table]) => {
      const fresh = isTable(table) && !(isTable(parent) && isTable(parent[sub]));
      if (fresh) added.push({ header: `${keyText(top)}.${keyText(sub)}`, table });
      return !fresh;
    });
    return inner.length === 0 && !isTable(parent) ? [] : [[top, Object.fromEntries(inner)]];
  });
  const text = patch(old, Object.fromEntries(kept), format);
  return added.reduce((file, { header, table }) => `${file.trimEnd()}${file.trim() === "" ? "" : "\n\n"}[${header}]\n${stringify(table, format)}`, text);
}

/**
 * The keys of `config.toml` for the setup, which changes many keys and writes them one time: `with` gives the settings of the file with
 * each text in place of the value of its key. A text works as in `changeSetting`. A file that fails the check of the loader throws its ConfigError.
 */
export async function readDraft(file: string): Promise<{ readonly settings: Setting[]; with(texts: ReadonlyMap<string, string>): Setting[] }> {
  const text = await readText(file);
  await checkConfig(file, text);
  const toml = readToml(file, text);
  return { settings: settingsIn(userFile, toml, []), with: (texts) => settingsIn(userFile, withTexts(toml, texts), []) };
}

/**
 * Sets each key of `config.toml` to its text, and gives the new settings. Each text works as in `changeSetting`. The new text of the file
 * goes through the check of the loader before it replaces the file, one time, and the file keeps its comments and its order. A bad value
 * throws the ConfigError of the loader and writes nothing.
 */
export async function changeSettings(file: string, texts: ReadonlyMap<string, string>): Promise<Setting[]> {
  const old = await readText(file);
  const before = readToml(file, old);
  const next = patched(old, before, withTexts(before, texts));
  await checkConfig(file, next);
  await Bun.write(file, next);
  return settingsIn(userFile, readToml(file, next), []);
}

/**
 * Sets one key of `config.toml` to a text from the menu, and gives the new settings. The key takes the text as a string
 * when its check takes a string, and else as a TOML value, for example `40`. An empty text removes the key, so the key
 * gets its default. The new text goes through the check of the loader before it replaces the file, and the file keeps its
 * comments and its order. A bad value throws the ConfigError of the loader and writes nothing.
 */
export function changeSetting(file: string, setting: Setting, text: string): Promise<Setting[]> {
  return changeSettings(file, new Map([[setting.key, text]]));
}
