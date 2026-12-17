/** Where a value sits: the file, and the key in the TOML of that file, for example `rungs[0].live[1].branch`. */
export type At = { file: string; key: string };

/** The one error of a bad config file. Its message names the file, the key, and the correct form. */
export class ConfigError extends Error {
  /** The config file that has the bad value. */
  readonly file: string;

  constructor(at: At, form: string) {
    super(`${at.file}: ${at.key} must be ${form}.`);
    this.file = at.file;
  }
}

/** The check of one key of a config file: the correct form of its value, and the parse of its TOML value. An absent key has the value undefined. */
export type Field<T> = { form: string; parse(value: unknown, at: At): T };
export type Parsed<F> = F extends Field<infer T> ? T : never;
type Fields = Record<string, Field<unknown>>;

export function fail(at: At, form: string): never {
  throw new ConfigError(at, form);
}

export function child(at: At, key: string | number): At {
  if (typeof key === "number") return { file: at.file, key: `${at.key}[${key}]` };
  return { file: at.file, key: at.key === "" ? key : `${at.key}.${key}` };
}

export function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function quoted(words: readonly string[]): string {
  return words.map((word) => `"${word}"`).join(", ");
}

export function text(form: string): Field<string> {
  return { form, parse: (value, at) => (typeof value === "string" && value.trim() !== "" ? value : fail(at, form)) };
}

export function choice<const T extends string>(options: readonly T[]): Field<T> & { options: readonly T[] } {
  const form = `one of ${quoted(options)}`;
  return { form, options, parse: (value, at) => options.find((option) => option === value) ?? fail(at, form) };
}

export function integer(min: number, max: number): Field<number> {
  const form = `an integer from ${min} to ${max}`;
  return {
    form,
    parse: (value, at) => (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : fail(at, form)),
  };
}

export const flag: Field<boolean> & { options: readonly boolean[] } = {
  form: "true or false",
  options: [true, false],
  parse: (value, at) => (typeof value === "boolean" ? value : fail(at, flag.form)),
};

export function list<F extends Field<unknown>>(item: F, form: string, min = 0): Field<Parsed<F>[]> & { item: F } {
  return {
    form,
    item,
    parse(value, at) {
      if (!Array.isArray(value) || value.length < min) return fail(at, form);
      return value.map((entry, index) => item.parse(entry, child(at, index)) as Parsed<F>);
    },
  };
}

/**
 * A table with a fixed set of keys. An absent table is an empty table, so each key gets its default. `renamed` maps each old key of the
 * table to its new key, so that a file with an old key fails with the name of the new key.
 */
export function table<F extends Fields>(fields: F, renamed: Readonly<Record<string, keyof F & string>> = {}): Field<{ [K in keyof F]: Parsed<F[K]> }> & { fields: F } {
  const keys = quoted(Object.keys(fields));
  const form = `a table with the keys ${keys}`;
  return {
    form,
    fields,
    parse(value, at) {
      const raw = value === undefined ? {} : isTable(value) ? value : fail(at, form);
      const unknown = Object.keys(raw).find((key) => !Object.hasOwn(fields, key));
      if (unknown !== undefined) {
        const next = Object.hasOwn(renamed, unknown) ? renamed[unknown] : undefined;
        fail(child(at, unknown), next === undefined ? `one of the keys ${keys}` : `renamed to ${child(at, next).key}`);
      }
      const parsed = Object.entries(fields).map(([key, field]) => [key, field.parse(raw[key], child(at, key))]);
      return Object.fromEntries(parsed) as { [K in keyof F]: Parsed<F[K]> };
    },
  };
}

/** A table with one sub-table for each option of `keys`, for example one table for each harness. `item` gives the check of the sub-table of one key. */
export function record<K extends string, T>(
  keys: Field<K> & { options: readonly K[] },
  item: (key: K) => Field<T>,
): Field<Record<K, T>> & { keys: typeof keys; items: Record<K, Field<T>> } {
  const form = `a table with the keys ${quoted(keys.options)}`;
  const items = Object.fromEntries(keys.options.map((key) => [key, item(key)])) as Record<K, Field<T>>;
  return {
    form,
    keys,
    items,
    parse(value, at) {
      const raw = value === undefined ? {} : isTable(value) ? value : fail(at, form);
      for (const key of Object.keys(raw)) keys.parse(key, child(at, key));
      const parsed = keys.options.map((key) => [key, items[key].parse(raw[key], child(at, key))]);
      return Object.fromEntries(parsed) as Record<K, T>;
    },
  };
}

/** A key that can have no value: absent, or an empty string. */
export function optional<F extends Field<unknown>>(field: F): Omit<F, "parse"> & Field<Parsed<F> | undefined> {
  return { ...field, parse: (value, at) => (value === undefined || value === "" ? undefined : (field.parse(value, at) as Parsed<F>)) };
}

export function withDefault<F extends Field<unknown>>(field: F, fallback: Parsed<F>): Omit<F, "parse"> & Field<Parsed<F>> {
  return { ...field, parse: (value, at) => (value === undefined ? fallback : (field.parse(value, at) as Parsed<F>)) };
}
