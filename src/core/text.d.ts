// Bun imports these files as text, with { type: "text" }: the schema, the writing skill of Lander, and the glossary and the
// configuration reference of `lander guide`.
declare module "*.sql" {
  const sql: string;
  export default sql;
}

declare module "*.md" {
  const markdown: string;
  export default markdown;
}
