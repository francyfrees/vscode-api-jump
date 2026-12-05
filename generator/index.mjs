#!/usr/bin/env node
// 可选的 NestJS 参考生成器：静态解析 TypeScript/JavaScript 控制器，输出 API Jump 的 JSON 路由地图。
// 不进插件包，也不与任何模板的 ai-map 共享代码；两者都只是同一份 JSON 契约的生产端。
// 用法：node generator/index.mjs [--root <dir>] [--out <file>] [--include <glob>] [--prefix <path>] [--markers <names>]
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";

const VERSION = 1;
const DEFAULT_INCLUDE = "**/*.controller.ts";
const DEFAULT_OUT = "docs/ai/project-map.json";
const ROUTE_DECORATORS = {
  Get: "GET",
  Post: "POST",
  Put: "PUT",
  Patch: "PATCH",
  Delete: "DELETE",
  All: "ALL",
  Head: "HEAD",
  Options: "OPTIONS",
  Sse: "GET",
};
/** 兜底跳过：即使没有 import，路由装饰器与控制器本身也不当作标记。 */
const SKIP_DECORATORS = new Set([
  "Controller",
  "ApiOperation",
  ...Object.keys(ROUTE_DECORATORS),
]);
const FRAMEWORK_MODULES = /^@nestjs\/(common|swagger)$/;
const METHOD_ORDER = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "ALL",
  "HEAD",
  "OPTIONS",
];
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".git",
  "coverage",
  "test",
  "tests",
  "__tests__",
  "e2e",
]);
const SKIP_FILE = /\.(spec|test|d)\.(ts|js|mts|cts|mjs|cjs)$/;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const rank = (method) => {
  const i = METHOD_ORDER.indexOf(method);
  return i < 0 ? METHOD_ORDER.length : i;
};

function globToRegExp(glob) {
  let re = "^";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else re += ".*";
      } else re += "[^/]*";
    } else if (ch === "?") re += "[^/]";
    else if (/[.+^${}()|[\]\\]/.test(ch)) re += `\\${ch}`;
    else re += ch;
  }
  return new RegExp(`${re}$`);
}

/** 递归收集匹配 include 的文件（相对 root 的 POSIX 路径，排好序）。 */
function walk(root, include) {
  const pattern = globToRegExp(include);
  const out = [];
  const visit = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => cmp(a.name, b.name))) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) visit(abs);
        continue;
      }
      if (
        !/\.(ts|js|mts|cts|mjs|cjs)$/.test(entry.name) ||
        SKIP_FILE.test(entry.name)
      )
        continue;
      const rel = posix.relative(root, abs);
      if (pattern.test(rel)) out.push(rel);
    }
  };
  visit(root);
  return out.sort(cmp);
}

function decoratorsOf(node) {
  return ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : [];
}

function decoratorInfo(deco) {
  const expression = deco.expression;
  if (ts.isCallExpression(expression))
    return {
      name: expression.expression.getText(),
      args: [...expression.arguments],
    };
  return { name: expression.getText(), args: [] };
}

const findDecorator = (node, name) =>
  decoratorsOf(node)
    .map(decoratorInfo)
    .find((d) => d.name === name);

/**
 * 文件内的字面量求值：字符串、无插值模板、数组，以及指向这些值的顶层常量。
 * 只认同一个文件里的常量，够覆盖 `@Controller(BASE)`、`setGlobalPrefix(PREFIX, { exclude: WELL_KNOWN })`。
 */
function fileResolver(source) {
  const declarations = new Map();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations)
      if (ts.isIdentifier(declaration.name) && declaration.initializer)
        declarations.set(declaration.name.text, declaration.initializer);
  }
  const resolve = (node, depth = 0) => {
    if (!node || depth > 10) return undefined;
    if (ts.isIdentifier(node)) {
      const initializer = declarations.get(node.text);
      return initializer ? resolve(initializer, depth + 1) : undefined;
    }
    if (
      ts.isAsExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node)
    )
      return resolve(node.expression, depth + 1);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text.replace(/_/g, ""));
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isArrayLiteralExpression(node)) {
      const values = node.elements.map((element) =>
        resolve(element, depth + 1),
      );
      return values.every((v) => typeof v === "string") ? values : undefined;
    }
    return undefined;
  };
  return resolve;
}

/**
 * 从 `@nestjs/common`、`@nestjs/swagger` 导入的装饰器名（含别名与命名空间导入）。
 * 装饰器来自这两个包时是框架能力，不写进 `markers`；项目自己的装饰器不受名字影响。
 */
function frameworkDecorators(source) {
  const named = new Set();
  const namespaces = new Set();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const module = statement.moduleSpecifier;
    if (!ts.isStringLiteral(module) || !FRAMEWORK_MODULES.test(module.text))
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    else if (ts.isNamedImports(bindings))
      for (const element of bindings.elements)
        named.add(element.name.text);
  }
  return { named, namespaces };
}

function isFrameworkDecorator(name, framework) {
  if (SKIP_DECORATORS.has(name) || framework.named.has(name)) return true;
  for (const namespace of framework.namespaces)
    if (name.startsWith(`${namespace}.`)) return true;
  return false;
}

/** `@ApiOperation({ summary })` 的说明文字；没有时返回空串。 */
function operationSummary(member, resolve) {
  const deco = findDecorator(member, "ApiOperation");
  const arg = deco?.args[0];
  if (!arg || !ts.isObjectLiteralExpression(arg)) return "";
  for (const property of arg.properties) {
    if (!ts.isPropertyAssignment(property)) continue;
    if (property.name.getText().replace(/^['"]|['"]$/g, "") !== "summary")
      continue;
    const value = resolve(property.initializer);
    return typeof value === "string"
      ? value.replace(/\s*\n\s*/g, " ").trim()
      : "";
  }
  return "";
}

/**
 * 装饰器参数的显示文本：能静态求值时用值，否则保留源码文本。
 * `@RequireRole(ROLE)` 若 ROLE 是同文件常量则显示其值；`Role.ADMIN` 这类表达式原样保留。
 */
function markerArgText(node, resolve) {
  const value = resolve(node);
  if (typeof value === "string") return value;
  if (typeof value === "number")
    return ts.isNumericLiteral(node) ? node.getText() : String(value);
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.join(", ");
  return node.getText().replace(/\s+/g, " ");
}

/**
 * 收集类或方法上的装饰器，按源码顺序输出，参数能求出时附在括号里。
 * 默认收集全部自定义装饰器；传入 `only` 时只保留名单内的名字。
 */
function markersOf(node, resolve, only, framework) {
  const found = [];
  for (const deco of decoratorsOf(node)) {
    const { name, args } = decoratorInfo(deco);
    if (isFrameworkDecorator(name, framework)) continue;
    if (only && !only.has(name)) continue;
    const texts = args.map((arg) => markerArgText(arg, resolve));
    found.push(texts.length ? `${name}(${texts.join(", ")})` : name);
  }
  return found;
}

function objectPath(node, resolve) {
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property)) continue;
    const name = property.name.getText().replace(/^['"]|['"]$/g, "");
    if (name === "path") return resolve(property.initializer);
  }
  return undefined;
}

function controllerPath(deco, resolve) {
  const arg = deco.args[0];
  if (!arg) return "";
  const value = resolve(arg);
  if (typeof value === "string") return value;
  const path = objectPath(arg, resolve);
  return typeof path === "string" ? path : "";
}

function methodPaths(deco, resolve) {
  if (!deco.args.length) return [""];
  const value = resolve(deco.args[0]);
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value : [];
}

/** 从 main.ts / *.setup.ts 里读取 setGlobalPrefix 与前缀排除项；有多处时取第一处。 */
function readGlobalPrefix(root) {
  const candidates = walk(root, "**/*.ts")
    .filter((rel) => /(^|\/)(main|app\.setup|[^/]+\.setup)\.ts$/.test(rel))
    .sort(cmp);
  const found = [];
  for (const rel of candidates) {
    let source;
    try {
      source = ts.createSourceFile(
        rel,
        readFileSync(join(root, rel), "utf8"),
        ts.ScriptTarget.Latest,
        true,
      );
    } catch {
      continue;
    }
    const resolve = fileResolver(source);
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "setGlobalPrefix"
      ) {
        const value = resolve(node.arguments[0]);
        const prefix = Array.isArray(value) ? value.join("/") : value;
        const options = node.arguments[1];
        const exclude = [];
        if (options && ts.isObjectLiteralExpression(options)) {
          for (const property of options.properties) {
            if (
              !ts.isPropertyAssignment(property) ||
              property.name.getText().replace(/^['"]|['"]$/g, "") !== "exclude"
            )
              continue;
            const list = resolve(property.initializer);
            if (Array.isArray(list)) {
              exclude.push(...list);
              continue;
            }
            if (!ts.isArrayLiteralExpression(property.initializer)) continue;
            for (const element of property.initializer.elements) {
              const value = resolve(element);
              const item =
                typeof value === "string"
                  ? value
                  : objectPath(element, resolve);
              if (typeof item === "string") exclude.push(item);
            }
          }
        }
        found.push({
          prefix: typeof prefix === "string" ? prefix : "",
          exclude,
          file: rel,
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found.length
    ? { ...found[0], count: found.length }
    : { prefix: "", exclude: [], file: "", count: 0 };
}

function joinPath(...segments) {
  const parts = segments
    .flatMap((segment) => String(segment ?? "").split("/"))
    .filter(Boolean);
  return `/${parts.join("/")}`;
}

const stripSlashes = (value) => String(value ?? "").replace(/^\/+|\/+$/g, "");

/** 解析 `root` 下的控制器，返回地图对象（不写文件）。 */
export function generate(options = {}) {
  const root = resolve(options.root ?? process.cwd());
  const include = options.include || DEFAULT_INCLUDE;
  const onlyMarkers = Array.isArray(options.markers)
    ? new Set(
        options.markers
          .map((name) => String(name).trim())
          .filter(Boolean),
      )
    : undefined;
  const detected = readGlobalPrefix(root);
  const prefix =
    options.prefix !== undefined
      ? stripSlashes(options.prefix)
      : stripSlashes(detected.prefix);
  const exclude = new Set(
    (detected.exclude ?? []).map(stripSlashes).filter(Boolean),
  );
  const controllers = [];
  const endpoints = [];
  for (const rel of walk(root, include)) {
    let source;
    try {
      source = ts.createSourceFile(
        rel,
        readFileSync(join(root, rel), "utf8"),
        ts.ScriptTarget.Latest,
        true,
      );
    } catch {
      continue;
    }
    const resolve = fileResolver(source);
    const framework = frameworkDecorators(source);
    for (const statement of source.statements) {
      if (!ts.isClassDeclaration(statement) || !statement.name) continue;
      const controller = findDecorator(statement, "Controller");
      if (!controller) continue;
      const basePath = controllerPath(controller, resolve);
      const classLine =
        source.getLineAndCharacterOfPosition(statement.name.getStart(source))
          .line + 1;
      controllers.push({
        name: statement.name.text,
        file: rel,
        line: classLine,
        basePath,
      });
      const classMarkers = markersOf(
        statement,
        resolve,
        onlyMarkers,
        framework,
      );
      for (const member of statement.members) {
        if (!ts.isMethodDeclaration(member)) continue;
        const route = decoratorsOf(member)
          .map(decoratorInfo)
          .find((d) => Object.hasOwn(ROUTE_DECORATORS, d.name));
        if (!route) continue;
        const paths = methodPaths(route, resolve);
        if (!paths.length) continue;
        const line =
          source.getLineAndCharacterOfPosition(member.name.getStart(source))
            .line + 1;
        const summary = operationSummary(member, resolve);
        const markers = [
          ...new Set([
            ...classMarkers,
            ...markersOf(member, resolve, onlyMarkers, framework),
          ]),
        ];
        for (const methodPath of paths) {
          const local = joinPath(basePath, methodPath).slice(1);
          const path = exclude.has(local)
            ? joinPath(local)
            : joinPath(prefix, local);
          endpoints.push({
            method: ROUTE_DECORATORS[route.name],
            path,
            sse: route.name === "Sse",
            controller: statement.name.text,
            file: rel,
            line,
            ...(summary ? { summary } : {}),
            ...(markers.length ? { markers } : {}),
          });
        }
      }
    }
  }
  controllers.sort(
    (a, b) => cmp(a.file, b.file) || a.line - b.line || cmp(a.name, b.name),
  );
  endpoints.sort(
    (a, b) =>
      cmp(a.path, b.path) ||
      rank(a.method) - rank(b.method) ||
      cmp(a.controller, b.controller) ||
      a.line - b.line,
  );
  return { version: VERSION, globalPrefix: prefix, controllers, endpoints };
}

/** 稳定序列化：两空格缩进 + 末尾换行，没有时间戳。 */
export function serialize(map) {
  return `${JSON.stringify(map, null, 2)}\n`;
}

function main() {
  const { values } = parseArgs({
    options: {
      root: { type: "string" },
      out: { type: "string" },
      include: { type: "string" },
      prefix: { type: "string" },
      markers: { type: "string" },
    },
  });
  const root = resolve(values.root ?? process.cwd());
  const markers = values.markers
    ? values.markers
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean)
    : undefined;
  const map = generate({
    root,
    include: values.include,
    prefix: values.prefix,
    markers,
  });
  const detected = readGlobalPrefix(root);
  if (detected.count > 1)
    console.warn(
      `api-jump-map: found ${detected.count} setGlobalPrefix calls; using ${detected.file}; pass --prefix to override`,
    );
  const out = isAbsolute(values.out ?? "")
    ? values.out
    : join(root, values.out ?? DEFAULT_OUT);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, serialize(map));
  console.log(`api-jump-map: wrote ${out} (${map.endpoints.length} endpoints)`);
}

const invoked =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invoked) main();
