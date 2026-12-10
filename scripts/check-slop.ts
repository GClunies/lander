import {
  parseSync,
  Visitor,
  type Argument,
  type ArrowFunctionExpression,
  type CallExpression,
  type Expression,
  type Function as FunctionNode,
  type ParamPattern,
  type TSAsExpression,
  type TSTypeAssertion,
} from "oxc-parser";
import { topLevelFunctions } from "./sources.ts";

const base = "origin/main";

const messages = {
  "forwarding-function": "The function only passes its parameters to another function. Call that function. See E1 in docs/elegance.md.",
  "swallowed-error": "The catch drops the error. Handle the error, or write a comment in the block that tells why the error is expected.",
  "assertion-free-test": "The test calls no expect, so it cannot fail. Assert the behavior that a user of the code sees.",
  "chained-type-assertion": "A type assertion casts another type assertion, so it hides a type error. Parse the value at the boundary. See E3 in docs/elegance.md.",
  "explicit-any": "The type any stops the type checks. Write the type, or parse an unknown value at the boundary. See E3 in docs/elegance.md.",
  "unknown-return": "The function returns unknown, so each caller must parse the value. Return the parsed type. See E3 in docs/elegance.md.",
};

type Rule = keyof typeof messages;
type Finding = { rule: Rule; offset: number };
type Callback = FunctionNode | ArrowFunctionExpression;

function git(...args: string[]): string {
  const run = Bun.spawnSync(["git", ...args]);
  if (run.exitCode === 0) return run.stdout.toString();
  console.error(`git ${args.join(" ")} failed. ${run.stderr.toString().trim()}`);
  process.exit(2);
}

function rootName(node: Expression): string | undefined {
  if (node.type === "Identifier") return node.name;
  if (node.type === "MemberExpression") return rootName(node.object);
  if (node.type === "CallExpression") return rootName(node.callee);
  return undefined;
}

function isReference(node: Expression): boolean {
  if (node.type === "Identifier") return true;
  return node.type === "MemberExpression" && !node.computed && isReference(node.object);
}

function plainName(node: ParamPattern | Argument): string | undefined {
  if (node.type === "Identifier") return node.name;
  if ((node.type === "RestElement" || node.type === "SpreadElement") && node.argument.type === "Identifier") return `...${node.argument.name}`;
  return undefined;
}

function forwards({ params, body }: Callback): boolean {
  const statement = body?.type === "BlockStatement" ? (body.body.length === 1 ? body.body[0] : undefined) : body;
  const value = statement?.type === "ReturnStatement" ? statement.argument : statement?.type === "ExpressionStatement" ? statement.expression : statement;
  const call = value?.type === "AwaitExpression" ? value.argument : value;
  if (call?.type !== "CallExpression" || !isReference(call.callee) || call.arguments.length !== params.length) return false;
  const names = params.map(plainName);
  return call.arguments.every((argument, index) => {
    const name = plainName(argument);
    return name !== undefined && name === names[index];
  });
}

function isCallback(node: Argument): node is Callback {
  return node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression";
}

function slop(file: string, text: string): Finding[] {
  const { program, comments } = parseSync(file, text, { preserveParens: false });
  const found: Finding[] = [];
  const report = (rule: Rule, node: { start: number }) => found.push({ rule, offset: node.start });
  const commented = (node: { start: number; end: number }) => comments.some((comment) => comment.start >= node.start && comment.end <= node.end);
  const tests: { call: CallExpression; callback: Callback }[] = [];
  const expects: number[] = [];
  const returnsUnknown = (node: Callback) => {
    const type = node.returnType?.typeAnnotation;
    const promised = type?.type === "TSTypeReference" && type.typeName.type === "Identifier" && type.typeName.name === "Promise" ? type.typeArguments?.params[0] : type;
    if (promised?.type === "TSUnknownKeyword") report("unknown-return", node);
  };
  const chained = (node: TSAsExpression | TSTypeAssertion) => {
    if (node.expression.type === "TSAsExpression" || node.expression.type === "TSTypeAssertion") report("chained-type-assertion", node);
  };

  for (const { node } of topLevelFunctions(program)) if (forwards(node)) report("forwarding-function", node);
  new Visitor({
    CatchClause(node) {
      if (node.body.body.length === 0 && !commented(node.body)) report("swallowed-error", node);
    },
    CallExpression(call) {
      const name = rootName(call.callee);
      const callback = call.arguments.findLast(isCallback);
      if (name === "expect") expects.push(call.start);
      if ((name === "test" || name === "it") && callback !== undefined) tests.push({ call, callback });
      const catches = call.callee.type === "MemberExpression" && !call.callee.computed && call.callee.property.type === "Identifier" && call.callee.property.name === "catch";
      if (catches && callback?.body?.type === "BlockStatement" && callback.body.body.length === 0 && !commented(callback)) report("swallowed-error", call);
    },
    TSAsExpression: chained,
    TSTypeAssertion: chained,
    TSAnyKeyword(node) {
      report("explicit-any", node);
    },
    FunctionDeclaration: returnsUnknown,
    FunctionExpression: returnsUnknown,
    ArrowFunctionExpression: returnsUnknown,
  }).visit(program);
  for (const { call, callback } of tests) {
    if (!expects.some((at) => at > callback.start && at < callback.end)) report("assertion-free-test", call);
  }
  return found;
}

const mergeBase = git("merge-base", "HEAD", base).trim();
const files = [
  ...git("diff", "--name-only", "-z", "--diff-filter=d", mergeBase).split("\0"),
  ...git("ls-files", "-z", "--others", "--exclude-standard").split("\0"),
]
  .filter((file) => /^(src|scripts|tests)\/.*\.tsx?$/.test(file))
  .sort();
const findings = (
  await Promise.all(
    files.map(async (file) => {
      const text = await Bun.file(file).text();
      return slop(file, text)
        .sort((a, b) => a.offset - b.offset)
        .map(({ rule, offset }) => `${file}:${text.slice(0, offset).split("\n").length} ${rule}: ${messages[rule]}`);
    }),
  )
).flat();

if (findings.length > 0) {
  console.error(findings.join("\n"));
  process.exit(1);
}
console.log(`Checked ${files.length} TypeScript files that changed against ${base}. No slop.`);
