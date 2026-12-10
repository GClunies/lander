import { dirname, join, relative, resolve } from "node:path";
import { parseSync, type ArrowFunctionExpression, type EcmaScriptModule, type Function as FunctionNode, type Program } from "oxc-parser";

/** The use of one module by one file, from all the import and export statements of the file. */
export type Import = {
  file: string;
  specifier: string;
  target: string | undefined;
  typeOnly: boolean;
  names: string[] | "all";
};

export type Source = { file: string; text: string; program: Program; module: EcmaScriptModule; imports: Import[] };

type TopLevelFunction = { name: string; node: FunctionNode | ArrowFunctionExpression };

export async function readSources(root: string): Promise<Source[]> {
  const files = await Array.fromAsync(new Bun.Glob("{src,scripts,tests}/**/*.{ts,tsx}").scan({ cwd: root }));
  return Promise.all(
    files.map(async (file) => {
      const text = await Bun.file(join(root, file)).text();
      const { program, module } = parseSync(file, text);
      return { file, text, program, module, imports: importsOf(root, file, text, module) };
    }),
  );
}

/** What one entry of an import or an export statement takes from a module: some names, all of them, or none. */
type Use = { specifier: string; isType: boolean; names: string[] | "all" };

function importsOf(root: string, file: string, text: string, module: EcmaScriptModule): Import[] {
  const uses: Use[] = [
    ...module.staticImports.flatMap(({ moduleRequest: { value: specifier }, entries }): Use[] =>
      entries.length === 0
        ? [{ specifier, isType: false, names: [] }]
        : entries.map(({ importName, isType }) => ({
            specifier,
            isType,
            names: importName.kind === "NamespaceObject" ? "all" : importName.name === null ? [] : [importName.name],
          })),
    ),
    ...module.staticExports.flatMap(({ entries }) =>
      entries.flatMap(({ moduleRequest, importName, isType }): Use[] =>
        moduleRequest === null ? [] : [{ specifier: moduleRequest.value, isType, names: importName.name === null ? "all" : [importName.name] }],
      ),
    ),
    ...module.dynamicImports.flatMap(({ moduleRequest }): Use[] => {
      const literal = /^(["'`])(.*)\1$/.exec(text.slice(moduleRequest.start, moduleRequest.end))?.[2];
      return literal === undefined ? [] : [{ specifier: literal, isType: false, names: "all" }];
    }),
  ];
  return [...Map.groupBy(uses, (use) => use.specifier)].map(([specifier, group]) => {
    const values = group.filter((use) => !use.isType);
    return {
      file,
      specifier,
      target: specifier.startsWith(".") || specifier.startsWith("/") ? relative(root, resolve(root, dirname(file), specifier)) : undefined,
      typeOnly: values.length === 0,
      names: values.some((use) => use.names === "all") ? "all" : values.flatMap((use) => (use.names === "all" ? [] : use.names)),
    };
  });
}

export function topLevelFunctions(program: Program): TopLevelFunction[] {
  return program.body.flatMap((statement): TopLevelFunction[] => {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type === "FunctionDeclaration") return declaration.id === null ? [] : [{ name: declaration.id.name, node: declaration }];
    if (declaration?.type !== "VariableDeclaration") return [];
    return declaration.declarations.flatMap(({ id, init }) =>
      id.type === "Identifier" && (init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression") ? [{ name: id.name, node: init }] : [],
    );
  });
}
