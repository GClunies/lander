type Field = { name: string; tenths: number };

/**
 * The complexity that Linear gives a query, by the rule of https://linear.app/developers/rate-limiting, rounded up: each property
 * is 0.1 point, each object 1 point, and a connection multiplies the points of its children by its argument `first`, or by 50
 * when it has none. A connection is a field with the argument `first` or the field `nodes`. The parser reads the fields, the
 * aliases, the arguments, and the selection sets of a query with variables, and no fragment.
 */
export function linearComplexity(query: string): number {
  // GraphQL ignores commas, so the tokens leave them out.
  const tokens: string[] = query.match(/[$_A-Za-z][_0-9A-Za-z]*|\d+|[{}()[\]:!]/g) ?? [];
  // The selection set of the query is the first brace: the variable definitions have none.
  let at = tokens.indexOf("{");
  const token = (offset = 0) => {
    const found = tokens[at + offset];
    if (found === undefined) throw new Error("The query ends before its last brace.");
    return found;
  };

  // Each count is in tenths of a point, so each sum is exact.
  const total = (fields: Field[]) => fields.reduce((sum, field) => sum + field.tenths, 0);

  function selectionSet(): Field[] {
    const fields: Field[] = [];
    at++;
    while (token() !== "}") fields.push(field());
    at++;
    return fields;
  }

  function field(): Field {
    let name = token();
    at++;
    if (token() === ":") {
      name = token(1);
      at += 2;
    }
    const first = token() === "(" ? argumentFirst() : undefined;
    if (token() !== "{") return { name, tenths: 1 };
    const children = selectionSet();
    const connection = first !== undefined || children.some((child) => child.name === "nodes");
    return { name, tenths: connection ? (first ?? 50) * total(children) : 10 + total(children) };
  }

  /** Reads the arguments of a field, and gives the value of its argument `first`. */
  function argumentFirst(): number | undefined {
    let depth = 0;
    let first: number | undefined;
    do {
      const read = token();
      at++;
      if ("({[".includes(read)) depth++;
      else if (")}]".includes(read)) depth--;
      else if (depth === 1 && read === "first" && token() === ":") first = Number(token(1));
    } while (depth > 0);
    return first;
  }

  return Math.ceil(total(selectionSet()) / 10);
}
