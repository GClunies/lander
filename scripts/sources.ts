import { dirname, join, relative, resolve } from "node:path";
import { parseSync, type EcmaScriptModule, type Program } from "oxc-parser";

export type Import = {
  file: string;
  specifier: string;
  target: string | undefined;
  typeOnly: boolean;
  names: string[] | "all";
};

export type Source = { file: string; text: string; program: Program; module: EcmaScriptModule; imports: Import[] };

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

function importsOf(root: string, file: string, text: string, module: EcmaScriptModule): Import[] {
  const toImport = (specifier: string, typeOnly: boolean, names: string[] | "all"): Import => ({
    file,
    specifier,
    target: specifier.startsWith(".") || specifier.startsWith("/") ? relative(root, resolve(root, dirname(file), specifier)) : undefined,
    typeOnly,
    names,
  });
  return [
    ...module.staticImports.map(({ moduleRequest, entries }) => {
      const values = entries.filter((entry) => !entry.isType);
      const names = values.some((entry) => entry.importName.kind === "NamespaceObject") ? "all" : values.flatMap((entry) => entry.importName.name ?? []);
      return toImport(moduleRequest.value, entries.length > 0 && values.length === 0, names);
    }),
    ...module.staticExports.flatMap(({ entries }) =>
      entries.flatMap(({ moduleRequest, importName, isType }) =>
        moduleRequest === null ? [] : [toImport(moduleRequest.value, isType, importName.name === null ? "all" : [importName.name])],
      ),
    ),
    ...module.dynamicImports.flatMap(({ moduleRequest }) => {
      const literal = /^(["'`])(.*)\1$/.exec(text.slice(moduleRequest.start, moduleRequest.end))?.[2];
      return literal === undefined ? [] : [toImport(literal, false, "all")];
    }),
  ];
}
