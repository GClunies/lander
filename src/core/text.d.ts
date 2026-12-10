// Bun imports these files as text, with { type: "text" }: the schema, and the writing skill of Lander.
declare module "*.sql" {
  const sql: string;
  export default sql;
}

declare module "*.md" {
  const markdown: string;
  export default markdown;
}
