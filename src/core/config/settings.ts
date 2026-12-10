import { patch } from "@decimalturn/toml-patch";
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

/** A value as TOML, for example `[{ path = "~/repos/data" }]`. */
function toml(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(toml).join(", ")}]`;
  if (!isTable(value)) return typeof value === "string" ? JSON.stringify(value) : String(value);
  const pairs = Object.entries(value).map(([key, inner]) => `${/^[\w-]+$/.test(key) ? key : JSON.stringify(key)} = ${toml(inner)}`);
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
  const key = path.map((part) => (/^[\w-]+$/.test(part) ? part : JSON.stringify(part))).join(".");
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

/** The text as a TOML value in a table, for example `{ value: 40 }`, or undefined when the text is not a TOML value. */
function tomlValue(text: string): Record<string, unknown> | undefined {
  try {
    const parsed = Bun.TOML.parse(`value = ${text}`);
    return isTable(parsed) ? parsed : undefined;
  } catch (error) {
    if (!(error instanceof BuildMessage)) throw error;
    return undefined;
  }
}

/** The TOML table with the value at the path. The value undefined removes the key at the path. */
function withValue(toml: unknown, [key = "", ...rest]: string[], value: unknown): Record<string, unknown> {
  const table = isTable(toml) ? toml : {};
  if (rest.length > 0) return { ...table, [key]: withValue(table[key], rest, value) };
  if (value !== undefined) return { ...table, [key]: value };
  return Object.fromEntries(Object.entries(table).filter(([other]) => other !== key));
}

/**
 * Sets one key of `config.toml` to a text from the menu, and gives the new settings. The key takes the text as a string
 * when its check takes a string, and else as a TOML value, for example `40`. An empty text removes the key, so the key
 * gets its default. The new text goes through the check of the loader before it replaces the file, and the file keeps its
 * comments and its order. A bad value throws the ConfigError of the loader and writes nothing.
 */
export async function changeSetting(file: string, setting: Setting, text: string): Promise<Setting[]> {
  const old = await readText(file);
  const value = text === "" ? undefined : takesText(setting.field, text) ? text : (tomlValue(text)?.value ?? text);
  const next = patch(old, withValue(readToml(file, old), setting.path, value), format);
  await checkConfig(file, next);
  await Bun.write(file, next);
  return settingsIn(userFile, readToml(file, next), []);
}
