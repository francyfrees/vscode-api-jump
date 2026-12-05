// 纯逻辑：不 require('vscode')，可以直接用 node --test 覆盖。
// 输入是编辑器里的文本与地图 JSON，输出是「光标下的路径命中」；文件读写、缓存与 provider 在 extension.js。
"use strict";

const DEFAULT_CALLS = [
  "api.get",
  "api.post",
  "api.put",
  "api.patch",
  "api.delete",
  "http.get",
  "http.post",
  "http.put",
  "http.patch",
  "http.delete",
  "download",
  "fetchBlob",
];
const DEFAULT_FACTORIES = ["crudApi", "treeApi"];
/** 内置装饰器说明（默认值）；地图只存名字，用户可在设置里覆盖或补充。 */
const DEFAULT_MARKER_DESCRIPTIONS = {
  Public: "无需登录",
  PlatformOnly: "仅平台级操作",
  HomeTenant: "固定在调用者本人的租户内",
  RequireFeature: "需开启对应功能开关",
  Idempotent: "防重复提交：短时间内相同请求返回 429",
  RequireRole: "需具备指定角色",
  OAuthScope: "需具备对应 OAuth scope",
  RateLimit: "限流：窗口（毫秒）内最多调用指定次数，超出返回 429",
  Sensitive: "操作日志脱敏字段",
};
const DEFAULT_INCLUDE = ["**/src/api/**", "**/src/views/**", "**/src/core/**"];
const DEFAULT_EXCLUDE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/__tests__/**",
  "**/*.spec.ts",
  "**/*.test.ts",
];
const HTTP_METHODS = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "head",
  "options",
  "all",
]);
const PERMISSION_MODES = new Set(["any", "all", "none"]);

/** 把配置项规范成 `{ call, arg, method, methodArg }`；缺函数名时返回 null。 */
function normalizeCall(item) {
  const call =
    typeof item === "string"
      ? item
      : item && typeof item.call === "string"
        ? item.call
        : "";
  if (!call) return null;
  const arg = Number.isInteger(item.arg) && item.arg >= 0 ? item.arg : 0;
  const last = call.split(".").pop().toLowerCase();
  const explicit =
    typeof item.method === "string" && item.method
      ? item.method.toUpperCase()
      : "";
  const method =
    explicit || (HTTP_METHODS.has(last) ? last.toUpperCase() : "ANY");
  const methodArg =
    Number.isInteger(item.methodArg) && item.methodArg >= 0
      ? item.methodArg
      : undefined;
  return { call, arg, method, methodArg };
}

/** 工厂配置，同样接受字符串；`kind` 决定展开成哪组标准端点。 */
function normalizeFactory(item) {
  const call =
    typeof item === "string"
      ? item
      : item && typeof item.call === "string"
        ? item.call
        : "";
  if (!call) return null;
  const arg = Number.isInteger(item.arg) && item.arg >= 0 ? item.arg : 0;
  const kind = typeof item.kind === "string" && item.kind ? item.kind : "crud";
  return { call, arg, kind };
}

/** 用户配置在前、内置默认在后，同名时用户覆盖内置；这样加一个词就能用，也能改默认的 arg/method。 */
function mergeCalls(user, defaults = DEFAULT_CALLS) {
  const out = [];
  const seen = new Set();
  for (const item of [...(Array.isArray(user) ? user : []), ...defaults]) {
    const call = normalizeCall(item);
    if (call && !seen.has(call.call)) {
      seen.add(call.call);
      out.push(call);
    }
  }
  return out;
}

function mergeFactories(user, defaults = DEFAULT_FACTORIES) {
  const out = [];
  const seen = new Set();
  for (const item of [...(Array.isArray(user) ? user : []), ...defaults]) {
    const factory = normalizeFactory(item);
    if (factory && !seen.has(factory.call)) {
      seen.add(factory.call);
      out.push(factory);
    }
  }
  return out;
}

/** 解析地图文本；坏文件返回 `{ error }`，不抛异常。非法接口条目直接过滤。 */
function parseMap(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    return { error: `invalid JSON: ${err.message}` };
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    return { error: "map must be a JSON object" };
  if (!Number.isInteger(data.version) || data.version < 1)
    return { error: "map.version must be a positive integer" };
  const controllers = (Array.isArray(data.controllers) ? data.controllers : [])
    .filter(isController)
    .map(normalizeController);
  const endpoints = (Array.isArray(data.endpoints) ? data.endpoints : [])
    .filter(isEndpoint)
    .map(normalizeEndpoint);
  return {
    map: {
      version: data.version,
      globalPrefix:
        typeof data.globalPrefix === "string" ? data.globalPrefix : "",
      controllers,
      endpoints,
    },
  };
}

const isController = (c) =>
  !!c &&
  typeof c === "object" &&
  typeof c.name === "string" &&
  !!c.name &&
  typeof c.file === "string" &&
  !!c.file;

const isEndpoint = (e) =>
  !!e &&
  typeof e === "object" &&
  typeof e.method === "string" &&
  !!e.method &&
  typeof e.path === "string" &&
  e.path.startsWith("/") &&
  typeof e.file === "string" &&
  !!e.file &&
  Number.isInteger(e.line) &&
  e.line > 0;

const stringList = (v) =>
  Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];

function normalizeController(c) {
  return {
    name: c.name,
    file: c.file,
    line: Number.isInteger(c.line) && c.line > 0 ? c.line : 1,
    basePath: typeof c.basePath === "string" ? c.basePath : "",
    permissions: stringList(c.permissions),
    permissionMode: PERMISSION_MODES.has(c.permissionMode)
      ? c.permissionMode
      : "none",
    markers: stringList(c.markers),
  };
}

function normalizeEndpoint(e) {
  return {
    method: e.method.toUpperCase(),
    path: e.path,
    sse: e.sse === true,
    controller: typeof e.controller === "string" ? e.controller : "",
    file: e.file,
    line: e.line,
    summary: typeof e.summary === "string" ? e.summary.trim() : "",
    permissions: stringList(e.permissions),
    permissionMode: PERMISSION_MODES.has(e.permissionMode)
      ? e.permissionMode
      : "none",
    markers: stringList(e.markers),
  };
}

/** 路径按段数分桶，匹配时只看同段数的接口。 */
function buildIndex(map) {
  const byCount = new Map();
  for (const endpoint of map.endpoints) {
    const count = segmentsOf(endpoint.path).length;
    const bucket = byCount.get(count);
    if (bucket) bucket.push(endpoint);
    else byCount.set(count, [endpoint]);
  }
  return { map, byCount };
}

/** 统一成以 `/` 开头、没有重复与末尾斜杠的路径；空串当作根。 */
function normalizePath(raw) {
  let p = String(raw ?? "").trim();
  p = p.split(/[?#]/)[0];
  p = p.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  if (!p.startsWith("/")) p = `/${p}`;
  if (p.length > 1) p = p.replace(/\/+$/, "");
  return p || "/";
}

const segmentsOf = (p) => normalizePath(p).split("/").filter(Boolean);

/** 前端路径补上全局前缀；已经带了就不重复。 */
function withPrefix(path, apiPrefix) {
  const p = normalizePath(path);
  const prefix = apiPrefix ? normalizePath(apiPrefix) : "";
  if (!prefix || prefix === "/") return p;
  if (p === prefix || p.startsWith(`${prefix}/`)) return p;
  return p === "/" ? prefix : `${prefix}${p}`;
}

/** 路径属于哪个文件：支持 `**`、`*`、`?`，两边都按 POSIX 比较。 */
const globCache = new Map();
function globToRegExp(glob) {
  const cached = globCache.get(glob);
  if (cached) return cached;
  let re = "^";
  const src = String(glob).replace(/\\/g, "/").replace(/^\.\//, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "*") {
      if (src[i + 1] === "*") {
        i++;
        if (src[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else re += ".*";
      } else re += "[^/]*";
    } else if (ch === "?") re += "[^/]";
    else if (/[.+^${}()|[\]\\]/.test(ch)) re += `\\${ch}`;
    else re += ch;
  }
  const compiled = new RegExp(`${re}$`);
  globCache.set(glob, compiled);
  return compiled;
}

function matchGlob(rel, glob) {
  return globToRegExp(glob).test(
    String(rel).replace(/\\/g, "/").replace(/^\.\//, ""),
  );
}

/** 同文件顶层的字符串常量：`export const BASE = '/x' as const`、带类型注解、无插值模板。 */
const CONST_RE =
  /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+?)?\s*=\s*(?:'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`)\s*(?:as\s+const)?\s*;?\s*(?:\/\/.*)?$/;

function collectConstants(text) {
  const out = Object.create(null);
  for (const line of String(text).split("\n")) {
    const m = CONST_RE.exec(line);
    if (!m) continue;
    if (m[2] !== undefined || m[3] !== undefined) out[m[1]] = m[2] ?? m[3];
    else out[m[1]] = foldTemplate(m[4] ?? "", out);
  }
  return out;
}

/** 模板里的插值：已经收集到的常量直接替换，其余运行时值折叠成动态段 `:p`。 */
function foldTemplate(raw, constants) {
  return raw.replace(/\$\{([^}]*)\}/g, (_, expr) => {
    const name = expr.trim();
    return /^[A-Za-z_$][\w$]*$/.test(name) &&
      typeof constants[name] === "string"
      ? constants[name]
      : ":p";
  });
}

/** 引号字符串的结束位置（不含），跨行可以；转义整对跳过。 */
function skipQuoted(text, start) {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === quote) return i + 1;
    i++;
  }
  return text.length;
}

/** 花括号表达式的结束位置（不含），用于模板插值里的对象、嵌套模板与字符串。 */
function skipBraced(text, start) {
  let depth = 1;
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      i = skipQuoted(text, i);
      continue;
    }
    if (ch === "`") {
      i = skipTemplate(text, i);
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (!depth) return i + 1;
    }
    i++;
  }
  return text.length;
}

function skipTemplate(text, start) {
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") return i + 1;
    if (ch === "$" && text[i + 1] === "{") {
      i = skipBraced(text, i + 2);
      continue;
    }
    i++;
  }
  return text.length;
}

/** 跳过 `crudApi<Vo>(` 里的泛型参数，返回 `(` 的位置；不是调用时返回 -1。 */
function findCallParen(text, from) {
  let i = from;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text[i] === "<") {
    let depth = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === "<") depth++;
      else if (ch === ">") {
        depth--;
        if (!depth) {
          i++;
          break;
        }
      } else if (ch === '"' || ch === "'") {
        i = skipQuoted(text, i);
        continue;
      }
      i++;
    }
    while (i < text.length && /\s/.test(text[i])) i++;
  }
  return text[i] === "(" ? i : -1;
}

/** 调用参数按顶层逗号切分，返回各自的起止偏移与结束括号位置。 */
function parseArgs(text, open) {
  const args = [];
  let depth = 0;
  let start = open + 1;
  let i = open + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      i = skipQuoted(text, i);
      continue;
    }
    if (ch === "`") {
      i = skipTemplate(text, i);
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl + 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (!depth) {
        const arg = trimRange(text, start, i);
        if (arg.start < i) args.push(arg);
        return { args, close: i };
      }
      depth--;
    } else if (ch === "," && !depth) {
      args.push(trimRange(text, start, i));
      start = i + 1;
    }
    i++;
  }
  return null;
}

function trimRange(text, start, end) {
  let a = start;
  let b = end;
  while (a < b && /\s/.test(text[a])) a++;
  while (b > a && /\s/.test(text[b - 1])) b--;
  return { start: a, end: b, text: text.slice(a, b) };
}

/** 参数是字符串、模板或常量标识符时才认；其余（对象、表达式）不当作路径。 */
function classifyArg(raw) {
  if (raw.startsWith("'") || raw.startsWith('"')) {
    return skipQuoted(raw, 0) === raw.length
      ? { kind: "literal", value: raw.slice(1, -1) }
      : null;
  }
  if (raw.startsWith("`")) {
    return skipTemplate(raw, 0) === raw.length
      ? { kind: "template", value: raw.slice(1, -1) }
      : null;
  }
  if (/^[A-Za-z_$][\w$]*$/.test(raw)) return { kind: "identifier", value: raw };
  return null;
}

/** 对象属性里第一个顶层冒号的位置；跳过字符串、模板、注释与嵌套括号。 */
function findTopLevelColon(text, start, end) {
  let depth = 0;
  let i = start;
  while (i < end) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      i = skipQuoted(text, i);
      continue;
    }
    if (ch === "`") {
      i = skipTemplate(text, i);
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? end : nl + 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close < 0 ? end : close + 2;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (depth) depth--;
    } else if (ch === ":" && depth === 0) return i;
    i++;
  }
  return -1;
}

/**
 * 对象参数里的顶层 `url`（可带引号）与 `method`：
 * `request({ url: '/x', method: 'post' })`。只认静态字符串值。
 */
function objectPathArg(text, arg) {
  if (!arg.text.startsWith("{")) return null;
  const parsed = parseArgs(text, arg.start);
  if (!parsed || parsed.close + 1 !== arg.end) return null;
  let path;
  let method;
  for (const prop of parsed.args) {
    if (!prop.text) continue;
    const colon = findTopLevelColon(text, prop.start, prop.end);
    if (colon < 0) continue;
    const keyRange = trimRange(text, prop.start, colon);
    let key = keyRange.text;
    if (key.startsWith("'") || key.startsWith('"') || key.startsWith("`")) {
      const keyKind = classifyArg(key);
      if (
        !keyKind ||
        (keyKind.kind !== "literal" && keyKind.kind !== "template")
      )
        continue;
      key = keyKind.value;
    }
    if (key === "url") {
      const valueRange = trimRange(text, colon + 1, prop.end);
      const kind = classifyArg(valueRange.text);
      if (!kind) return null;
      path = {
        kind: kind.kind,
        value: kind.value,
        start: valueRange.start,
        end: valueRange.end,
      };
    } else if (key === "method") {
      const valueRange = trimRange(text, colon + 1, prop.end);
      const kind = classifyArg(valueRange.text);
      if (kind && (kind.kind === "literal" || kind.kind === "template")) {
        const upper = kind.value.trim().toUpperCase();
        if (HTTP_METHODS.has(upper.toLowerCase())) method = upper;
      }
    }
  }
  return path ? { ...path, method } : null;
}

/** 前一个词，用来排除 `function download(` 这类同名声明。 */
function prevWord(text, at) {
  let i = at - 1;
  while (i >= 0 && /\s/.test(text[i])) i--;
  const end = i + 1;
  while (i >= 0 && /[\w$]/.test(text[i])) i--;
  return text.slice(i + 1, end);
}

/**
 * 扫描源码里的调用，返回路径参数的位置与推导出的方法。
 * 只认配置里的调用名；注释、字符串与模板正文里的同名文字不算，函数声明也不算。
 */
function extractCalls(text, options = {}) {
  const calls = mergeCalls(options.calls ?? DEFAULT_CALLS, []);
  const factories = mergeFactories(options.factories ?? DEFAULT_FACTORIES, []);
  const callMap = new Map(calls.map((c) => [c.call, c]));
  const factoryMap = new Map(factories.map((f) => [f.call, f]));
  const src = String(text);
  const hits = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i);
      i = nl < 0 ? src.length : nl + 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = skipQuoted(src, i);
      continue;
    }
    if (ch === "`") {
      i = skipTemplate(src, i);
      continue;
    }
    if (!/[A-Za-z_$]/.test(ch)) {
      i++;
      continue;
    }
    let j = i;
    while (j < src.length && /[\w$]/.test(src[j])) j++;
    let name = src.slice(i, j);
    while (src[j] === "." && /[A-Za-z_$]/.test(src[j + 1] ?? "")) {
      let k = j + 1;
      while (k < src.length && /[\w$]/.test(src[k])) k++;
      name += src.slice(j, k);
      j = k;
    }
    const call = callMap.get(name);
    const factory = factoryMap.get(name);
    const paren = call || factory ? findCallParen(src, j) : -1;
    if (paren < 0 || prevWord(src, i) === "function") {
      i = j;
      continue;
    }
    const parsed = parseArgs(src, paren);
    if (!parsed) {
      i = j;
      continue;
    }
    let after = parsed.close + 1;
    while (after < src.length && /\s/.test(src[after])) after++;
    // 方法定义 / 对象方法的形如 `download(url) {`，不是调用
    if (src[after] === "{" && !name.includes(".")) {
      i = j;
      continue;
    }
    const config = call ?? factory;
    const arg = parsed.args[config.arg];
    let kind = arg && classifyArg(arg.text);
    let pathStart = arg && arg.start;
    let pathEnd = arg && arg.end;
    let objectMethod;
    // 对象参数只看顶层 url：request({ url: '/x', method: 'post' })
    if (!kind && arg && arg.text.startsWith("{")) {
      const found = objectPathArg(text, arg);
      if (found) {
        kind = { kind: found.kind, value: found.value };
        pathStart = found.start;
        pathEnd = found.end;
        objectMethod = found.method;
      }
    }
    if (!kind) {
      i = j;
      continue;
    }
    let method = call ? call.method : "ANY";
    if (call && objectMethod) method = objectMethod;
    if (call && !objectMethod && call.methodArg !== undefined) {
      const methodArg = parsed.args[call.methodArg];
      const value = methodArg && classifyArg(methodArg.text);
      if (value && (value.kind === "literal" || value.kind === "template")) {
        const upper = value.value.trim().toUpperCase();
        if (HTTP_METHODS.has(upper.toLowerCase())) method = upper;
      }
    }
    hits.push({
      name,
      kind: call ? "call" : "factory",
      factoryKind: factory?.kind,
      method,
      start: pathStart,
      end: pathEnd,
      argKind: kind.kind,
      argText: kind.value,
    });
    i = j;
  }
  return hits.sort((a, b) => a.start - b.start);
}

/** 命中展开成完整请求路径；常量查不到时返回 undefined。 */
function evaluatePath(hit, options = {}) {
  const constants = options.constants ?? {};
  let raw;
  if (hit.argKind === "identifier") {
    raw = constants[hit.argText];
    if (typeof raw !== "string") return undefined;
  } else if (hit.argKind === "template") {
    raw = foldTemplate(hit.argText, constants);
  } else {
    raw = hit.argText;
  }
  return withPrefix(raw, options.apiPrefix ?? "");
}

/** 工厂调用展开成标准端点；`base` 已经带好全局前缀。 */
function factoryCandidates(base, kind = "crud") {
  const root = normalizePath(base);
  const parent = root === "/" ? "" : root;
  const one = `${parent}/:p`;
  const rows =
    kind === "tree"
      ? [
          ["GET", root],
          ["POST", root],
          ["GET", one],
          ["PUT", one],
          ["DELETE", one],
        ]
      : [
          ["GET", root],
          ["POST", root],
          ["GET", one],
          ["PUT", one],
          ["DELETE", one],
          ["POST", `${parent}/batch-delete`],
          ["GET", `${parent}/export`],
        ];
  return rows.map(([method, path]) => ({ method, path }));
}

const isDynamicSegment = (segment) => segment.startsWith(":");

/**
 * 找同一路径的接口：段数一致，后端 `:id` / `:id(\d+)` 与前端 `:p` 都匹配任意一段；
 * 方法一致或接口是 ALL；前端方法为 ANY（工厂、自定义入口）时匹配全部方法。
 */
function matchEndpoints(path, method, index) {
  const wanted = segmentsOf(path);
  const bucket = index.byCount.get(wanted.length) ?? [];
  const out = [];
  const seen = new Set();
  for (const endpoint of bucket) {
    const segments = segmentsOf(endpoint.path);
    const same = segments.every(
      (segment, i) =>
        isDynamicSegment(segment) ||
        segment === wanted[i] ||
        wanted[i] === ":p",
    );
    if (!same) continue;
    if (
      method &&
      method !== "ANY" &&
      endpoint.method !== method &&
      endpoint.method !== "ALL"
    )
      continue;
    const key = `${endpoint.method} ${endpoint.path} ${endpoint.file} ${endpoint.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(endpoint);
  }
  return out;
}

/** 四位以上的数字按 JS 习惯分组：60000 → 60_000。 */
function groupDigits(text) {
  return text.replace(/\B(?=(\d{3})+(?!\d))/g, "_");
}

/** 装饰器参数逐项去空白；纯数字且四位以上时加下划线。 */
function formatMarkerArgs(raw) {
  return raw
    .split(",")
    .map((part) => {
      const value = part.trim();
      return /^\d+$/.test(value) && value.length >= 4
        ? groupDigits(value)
        : value;
    })
    .join(", ");
}

/** 取能表示该数值的最大单位，小数最多保留一位：69.444… → 69.4。 */
function spanValue(value) {
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 10) / 10);
}

/** 把毫秒数说成人话，统一带数字：60000 → 每 1 分钟，30000 → 每 30 秒，6e9 → 每 69.4 天。 */
function spanOf(ms) {
  if (ms >= 86400000) return `每 ${spanValue(ms / 86400000)} 天`;
  if (ms >= 3600000) return `每 ${spanValue(ms / 3600000)} 小时`;
  if (ms >= 60000) return `每 ${spanValue(ms / 60000)} 分钟`;
  if (ms >= 1000) return `每 ${spanValue(ms / 1000)} 秒`;
  return `每 ${ms} 毫秒`;
}

/** RateLimit(limit, ttlMs) 换算成「每 1 分钟最多 N 次」；参数不是数字时用通用说明。 */
function describeRateLimit(raw, fallback) {
  const parts = raw.split(",");
  if (parts.length < 2) return fallback;
  const limit = Number(parts[0].trim().replaceAll("_", ""));
  const ttl = Number(parts[1].trim().replaceAll("_", ""));
  if (
    !Number.isInteger(limit) ||
    limit <= 0 ||
    !Number.isFinite(ttl) ||
    ttl <= 0
  )
    return fallback;
  return `限流：${spanOf(ttl)}最多 ${limit} 次，超出返回 429`;
}

/** Hover 里的单个接口：方法、路径、摘要、控制器、位置、权限与装饰器；缺失的可选项不显示。 */
function formatEndpoint(
  endpoint,
  markerDescriptions = DEFAULT_MARKER_DESCRIPTIONS,
) {
  const lines = [
    `\`${endpoint.method}${endpoint.sse ? " (SSE)" : ""}\` \`${endpoint.path}\``,
  ];
  if (endpoint.summary) lines.push("", endpoint.summary);
  const bullets = [];
  if (endpoint.controller) bullets.push(`- 控制器：\`${endpoint.controller}\``);
  if (endpoint.file)
    bullets.push(
      `- 位置：\`${endpoint.file}${endpoint.line ? `:${endpoint.line}` : ""}\``,
    );
  const permissions = endpoint.permissions ?? [];
  const markers = endpoint.markers ?? [];
  if (permissions.length) {
    const joiner = endpoint.permissionMode === "all" ? " + " : " / ";
    bullets.push(`- 权限：${permissions.map((p) => `\`${p}\``).join(joiner)}`);
  }
  if (markers.length) {
    const shown = markers.map((marker) => {
      // 装饰器保留参数；纯数字参数按 60_000 分组，RateLimit 再换算成人话
      const match = /^([A-Za-z_$][\w$]*)\((.*)\)$/.exec(marker);
      const name = match ? match[1] : marker;
      const rawArgs = match ? match[2].trim() : "";
      const args = formatMarkerArgs(rawArgs);
      const description =
        name === "RateLimit"
          ? describeRateLimit(rawArgs, markerDescriptions[name] ?? "")
          : markerDescriptions[name];
      const call = `\`@${name}${args ? `(${args})` : ""}\``;
      return `${call}${description ? ` — ${description}` : ""}`;
    });
    // 不论一个还是多个都用同一层级：标题一行，装饰器逐条列在下面
    bullets.push("- 装饰器：", ...shown.map((item) => `  - ${item}`));
  }
  if (bullets.length) lines.push("", ...bullets);
  return lines.join("\n");
}

module.exports = {
  DEFAULT_CALLS,
  DEFAULT_FACTORIES,
  DEFAULT_MARKER_DESCRIPTIONS,
  DEFAULT_INCLUDE,
  DEFAULT_EXCLUDE,
  parseMap,
  buildIndex,
  collectConstants,
  extractCalls,
  evaluatePath,
  factoryCandidates,
  matchEndpoints,
  matchGlob,
  normalizePath,
  formatEndpoint,
  mergeCalls,
  mergeFactories,
};
