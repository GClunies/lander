import { expect, test } from "bun:test";
import { openDatabase } from "../../../src/core/database.ts";

type Column = { name: string; type: string; notnull: number; pk: number };

/** The Mermaid lines of the schema, with no comments: each table, its columns and keys, and its foreign keys. */
function diagram(): string[] {
  const db = openDatabase(":memory:");
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY rowid").all();
  return [
    "erDiagram",
    ...tables.flatMap(({ name: table }) => {
      const columns = db.query<Column, [string]>("SELECT name, type, \"notnull\", pk FROM pragma_table_info(?)").all(table);
      const parents = new Map(
        db.query<{ table: string; from: string }, [string]>("SELECT \"table\", \"from\" FROM pragma_foreign_key_list(?)").all(table).map((f) => [f.from, f.table]),
      );
      const unique = new Set(
        db
          .query<{ name: string }, [string]>(
            "SELECT info.name FROM pragma_index_list(?1) AS list, pragma_index_info(list.name) AS info WHERE list.origin = 'u' AND (SELECT count(*) FROM pragma_index_info(list.name)) = 1",
          )
          .all(table)
          .map((c) => c.name),
      );
      // A primary key of one column is unique too, and SQLite never stores a null in it, although the pragma gives notnull 0.
      const whole = (c: Column) => c.pk > 0 && columns.filter((other) => other.pk > 0).length === 1;
      const keys = (c: Column) => [c.pk > 0 && "PK", parents.has(c.name) && "FK", unique.has(c.name) && "UK"].filter(Boolean).join(", ");
      return [
        `  ${table} {`,
        ...columns.map((c) => `    ${c.type} ${c.name}${keys(c) === "" ? "" : ` ${keys(c)}`}`),
        "  }",
        ...columns.flatMap((c) => {
          const parent = parents.get(c.name);
          if (parent === undefined) return [];
          return [`  ${parent} ${c.notnull === 1 || whole(c) ? "||" : "|o"}--${unique.has(c.name) || whole(c) ? "o|" : "o{"} ${table} : "${c.name}"`];
        }),
      ];
    }),
  ];
}

test("the diagram in docs/data-model.md is the schema", async () => {
  const doc = await Bun.file(`${import.meta.dir}/../../../docs/data-model.md`).text();
  const block = /```mermaid\n(?<lines>[\s\S]*?)\n```/.exec(doc)?.groups?.lines ?? "";
  const withoutComments = block.split("\n").map((line) => line.replace(/^(\s+[A-Z]+ \w+(?: [A-Z, ]+)?) "[^"]*"$/, "$1"));
  expect(withoutComments).toEqual(diagram());
});
