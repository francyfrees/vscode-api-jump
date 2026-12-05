"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const lib = require("../lib");

const endpoint = (method, path, extra = {}) => ({
  method,
  path,
  sse: false,
  controller: "UsersController",
  file: "src/users.controller.ts",
  line: 10,
  permissions: [],
  permissionMode: "none",
  markers: [],
  ...extra,
});

test("parseMap 接受合法地图并过滤坏接口", () => {
  const map = {
    version: 1,
    globalPrefix: "api",
    controllers: [
      { name: "UsersController", file: "src/users.controller.ts", line: 1 },
    ],
    endpoints: [
      endpoint("GET", "/api/users", { summary: "用户列表" }),
      { method: "GET", path: "no-slash", file: "a.ts", line: 1 },
      { method: "GET", path: "/api/x", file: "a.ts", line: 0 },
    ],
  };
  const { map: parsed, error } = lib.parseMap(JSON.stringify(map));
  assert.equal(error, undefined);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.globalPrefix, "api");
  assert.equal(parsed.controllers.length, 1);
  assert.equal(parsed.endpoints.length, 1);
  assert.equal(parsed.endpoints[0].summary, "用户列表");
  assert.deepEqual(parsed.endpoints[0].permissions, []);
});

test("parseMap 对坏文件返回 error 而不抛异常", () => {
  assert.match(lib.parseMap("{oops").error, /invalid JSON/);
  assert.match(lib.parseMap("[]").error, /object/);
  assert.match(lib.parseMap('{"endpoints":[]}').error, /version/);
});

test("collectConstants 只收顶层字符串常量并折叠模板插值", () => {
  const constants = lib.collectConstants(
    [
      "export const BASE = '/agent/automations'",
      "const NAME: string = '/auth'",
      "export const SUFFIX = '/me' as const",
      "const FULL = `${BASE}/:id`",
      "  const NESTED = '/skipped'",
      "const NUMBER = 1",
    ].join("\n"),
  );
  assert.equal(constants.BASE, "/agent/automations");
  assert.equal(constants.NAME, "/auth");
  assert.equal(constants.SUFFIX, "/me");
  assert.equal(constants.FULL, "/agent/automations/:id");
  assert.equal(constants.NESTED, undefined);
  assert.equal(constants.NUMBER, undefined);
});

test("extractCalls 识别默认调用、泛型、多行与字符串/注释排除", () => {
  const source = [
    "// api.get('/fake')",
    "const s = \"api.post('/fake')\"",
    "api.get<Page<Vo>>('/agent/options', { params })",
    "api.post(",
    "  '/agent/automations',",
    "  dto,",
    ")",
  ].join("\n");
  const hits = lib.extractCalls(source);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].name, "api.get");
  assert.equal(hits[0].method, "GET");
  assert.equal(hits[0].argText, "/agent/options");
  assert.equal(hits[1].name, "api.post");
  assert.equal(hits[1].method, "POST");
  assert.equal(hits[1].argText, "/agent/automations");
});

test("extractCalls 跳过函数声明与对象方法定义", () => {
  const source = [
    "function download(url) { return url }",
    "const api = { download(url) { return url } }",
    "download('/real')",
  ].join("\n");
  const hits = lib.extractCalls(source);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].start > source.indexOf("download('/real')"), true);
  assert.equal(lib.evaluatePath(hits[0]), "/real");
});

test("extractCalls 支持自定义入口、参数位置与方法来源", () => {
  const source = [
    "signIn('/auth/login', body)",
    "request(body, '/auth/logout', 'POST')",
  ].join("\n");
  const hits = lib.extractCalls(source, {
    calls: ["signIn", { call: "request", arg: 1, methodArg: 2 }],
    factories: [],
  });
  assert.equal(hits.length, 2);
  assert.equal(hits[0].name, "signIn");
  assert.equal(hits[0].method, "ANY");
  assert.equal(hits[0].argText, "/auth/login");
  assert.equal(hits[1].name, "request");
  assert.equal(hits[1].method, "POST");
  assert.equal(hits[1].argText, "/auth/logout");
});

test("extractCalls 识别工厂调用（含泛型）", () => {
  const hits = lib.extractCalls(
    "crudApi<PositionVo>('/iam/positions')\ntreeApi('/iam/depts')",
  );
  assert.equal(hits.length, 2);
  assert.equal(hits[0].kind, "factory");
  assert.equal(hits[0].factoryKind, "crud");
  assert.equal(hits[1].factoryKind, "crud");
  assert.equal(
    lib.evaluatePath(hits[0], { apiPrefix: "/api" }),
    "/api/iam/positions",
  );
});

test("extractCalls 不把对象参数当作路径", () => {
  const hits = lib.extractCalls("http.request({ url, method })", {
    calls: ["http.request"],
    factories: [],
  });
  assert.equal(hits.length, 0);
});

test("extractCalls 识别对象参数里的 url 与 method", () => {
  const source = [
    "export const authCheckLoginPost = async (data) => {",
    "  return request({",
    "    url: '/system/auth/checkLogin',",
    "    method: 'post',",
    "    showLoading: false,",
    "    data,",
    "  })",
    "}",
  ].join("\n");
  const hits = lib.extractCalls(source, { calls: ["request"], factories: [] });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].method, "POST");
  assert.equal(hits[0].argKind, "literal");
  assert.equal(hits[0].argText, "/system/auth/checkLogin");
  assert.equal(
    source.slice(hits[0].start, hits[0].end),
    "'/system/auth/checkLogin'",
  );
  assert.equal(lib.evaluatePath(hits[0]), "/system/auth/checkLogin");
});

test("对象参数的 url 支持模板、同文件常量与引号键", () => {
  const source = [
    "const BASE = '/system'",
    "request({ url: `${BASE}/auth/checkLogin`, method: 'post' })",
    'request({ "url": CHECK_LOGIN, method: \'get\' })',
  ].join("\n");
  const hits = lib.extractCalls(source, { calls: ["request"], factories: [] });
  assert.equal(hits.length, 2);
  const constants = lib.collectConstants(source);
  assert.equal(
    lib.evaluatePath(hits[0], { constants }),
    "/system/auth/checkLogin",
  );
  assert.equal(hits[1].argKind, "identifier");
  assert.equal(hits[1].method, "GET");
});

test("对象参数只识别顶层静态 url，method 可回退到配置", () => {
  const source = [
    "request({ url: makeUrl(id), method: 'post' })",
    "request({ url: BASE + '/x', method: 'post' })",
    "request({ url: opts.url, method: 'post' })",
    "request({ data: { url: '/fake' }, method: 'post' })",
    "request({ url: '/real' })",
  ].join("\n");
  const hits = lib.extractCalls(source, {
    calls: [{ call: "request", method: "PATCH" }],
    factories: [],
  });
  assert.equal(hits.length, 1);
  assert.equal(lib.evaluatePath(hits[0]), "/real");
  assert.equal(hits[0].method, "PATCH");
  assert.equal(
    lib.extractCalls(source, { calls: [], factories: [] }).length,
    0,
  );
});

test("evaluatePath 解析同文件常量、动态段、查询串与前缀", () => {
  const source = [
    "const BASE = '/storage/objects'",
    "fetchBlob(`${BASE}/${encodeURIComponent(fileId)}/download?x=1#y`)",
  ].join("\n");
  const hit = lib.extractCalls(source, {
    calls: ["fetchBlob"],
    factories: [],
  })[0];
  const constants = lib.collectConstants(source);
  assert.equal(
    lib.evaluatePath(hit, { constants, apiPrefix: "/api" }),
    "/api/storage/objects/:p/download",
  );
  assert.equal(
    lib.evaluatePath(hit, { constants }),
    "/storage/objects/:p/download",
  );
  const prefixed = lib.extractCalls("api.get('/api/users')");
  assert.equal(
    lib.evaluatePath(prefixed[0], { apiPrefix: "/api" }),
    "/api/users",
  );
  const missing = lib.extractCalls("api.get(MISSING)");
  assert.equal(lib.evaluatePath(missing[0], { constants: {} }), undefined);
  assert.equal(
    lib.evaluatePath(missing[0], {
      constants: { MISSING: "/fallback" },
      apiPrefix: "/api",
    }),
    "/api/fallback",
  );
});

test("factoryCandidates 展开 CRUD 与树端点", () => {
  const crud = lib.factoryCandidates("/api/users", "crud");
  assert.deepEqual(
    crud.map((c) => `${c.method} ${c.path}`),
    [
      "GET /api/users",
      "POST /api/users",
      "GET /api/users/:p",
      "PUT /api/users/:p",
      "DELETE /api/users/:p",
      "POST /api/users/batch-delete",
      "GET /api/users/export",
    ],
  );
  const tree = lib.factoryCandidates("/api/depts", "tree");
  assert.deepEqual(
    tree.map((c) => `${c.method} ${c.path}`),
    [
      "GET /api/depts",
      "POST /api/depts",
      "GET /api/depts/:p",
      "PUT /api/depts/:p",
      "DELETE /api/depts/:p",
    ],
  );
});

test("matchEndpoints 匹配动态段、ALL 与大小写，并按位置去重", () => {
  const map = {
    version: 1,
    globalPrefix: "api",
    controllers: [],
    endpoints: [
      endpoint("GET", "/api/users"),
      endpoint("POST", "/api/users"),
      endpoint("GET", "/api/users/:id", { line: 12 }),
      endpoint("PUT", "/api/users/:id", { line: 14 }),
      endpoint("DELETE", "/api/users/:id", { line: 16 }),
      endpoint("POST", "/api/users/batch-delete", { line: 18 }),
      endpoint("GET", "/api/users/export", { line: 20 }),
      endpoint("GET", "/api/files/:fileId/download", { line: 22 }),
      endpoint("ALL", "/api/health", { line: 24 }),
      endpoint("GET", "/api/users", { line: 26 }),
    ],
  };
  const index = lib.buildIndex(map);
  const lines = (hits) => hits.map((e) => e.line);
  assert.deepEqual(
    lines(lib.matchEndpoints("/api/users", "GET", index)),
    [10, 26],
  );
  assert.deepEqual(
    lines(lib.matchEndpoints("/api/users/:p", "PUT", index)),
    [14],
  );
  assert.deepEqual(
    lines(lib.matchEndpoints("/api/users/:p/", "DELETE", index)),
    [16],
  );
  assert.deepEqual(
    lines(lib.matchEndpoints("/api/files/:p/download", "GET", index)),
    [22],
  );
  assert.deepEqual(
    lines(lib.matchEndpoints("/api/health", "POST", index)),
    [24],
  );
  assert.deepEqual(lines(lib.matchEndpoints("/API/users", "GET", index)), []);
});

test("matchGlob 支持 **、* 与 ?", () => {
  assert.equal(lib.matchGlob("apps/web/src/api/a.ts", "**/src/api/**"), true);
  assert.equal(lib.matchGlob("src/api/a.ts", "**/src/api/**"), true);
  assert.equal(
    lib.matchGlob("apps/web/src/views/a.ts", "**/src/api/**"),
    false,
  );
  assert.equal(lib.matchGlob("a/b.spec.ts", "**/*.spec.ts"), true);
  assert.equal(lib.matchGlob("a/b.ts", "**/*.spec.ts"), false);
  assert.equal(lib.matchGlob("a/b.ts", "**/?.ts"), true);
  assert.equal(lib.matchGlob("a/bc.ts", "**/?.ts"), false);
});

test("formatEndpoint 输出摘要、分行与 SSE", () => {
  const text = lib.formatEndpoint(
    endpoint("GET", "/api/events", {
      sse: true,
      controller: "EventsController",
      file: "src/events.controller.ts",
      line: 7,
      summary: "实时事件流",
      permissions: ["agent.chat.use", "agent.usage.browse"],
      permissionMode: "any",
      markers: ["HomeTenant", "Idempotent"],
    }),
  );
  assert.match(text, /^`GET \(SSE\)` `\/api\/events`\n\n实时事件流\n\n/);
  assert.match(text, /^- 控制器：`EventsController`$/m);
  assert.match(text, /^- 位置：`src\/events\.controller\.ts:7`$/m);
  assert.match(text, /^- 权限：`agent\.chat\.use` \/ `agent\.usage\.browse`$/m);
  assert.match(
    text,
    /^- 装饰器：\n {2}- `@HomeTenant` — 固定在调用者本人的租户内\n {2}- `@Idempotent` — 防重复提交：短时间内相同请求返回 429$/m,
  );
  const bare = lib.formatEndpoint(
    endpoint("POST", "/api/x", { controller: "" }),
  );
  assert.doesNotMatch(bare, /权限/);
  assert.doesNotMatch(bare, /装饰器/);
});

test("formatEndpoint 原样显示带参数的装饰器，说明按名字查", () => {
  const text = lib.formatEndpoint(
    endpoint("GET", "/api/x", { markers: ["RequireFeature(demo)", "Custom"] }),
    { RequireFeature: "需开启对应功能开关" },
  );
  assert.match(
    text,
    /^- 装饰器：\n {2}- `@RequireFeature\(demo\)` — 需开启对应功能开关\n {2}- `@Custom`$/m,
  );
  assert.match(
    lib.formatEndpoint(endpoint("GET", "/api/x", { markers: ["Public"] })),
    /^- 装饰器：\n {2}- `@Public` — 无需登录$/m,
  );
  assert.match(
    lib.formatEndpoint(
      endpoint("GET", "/api/x", { markers: ["PlatformOnly(root)"] }),
    ),
    /^- 装饰器：\n {2}- `@PlatformOnly\(root\)` — 仅平台级操作$/m,
  );
  assert.match(
    lib.formatEndpoint(
      endpoint("GET", "/api/x", { markers: ["RateLimit(10, 60000)"] }),
    ),
    /`@RateLimit\(10, 60_000\)` — 限流：每 1 分钟最多 10 次，超出返回 429/,
  );
  assert.match(
    lib.formatEndpoint(
      endpoint("GET", "/api/x", { markers: ["RateLimit(20, 30000)"] }),
    ),
    /`@RateLimit\(20, 30_000\)` — 限流：每 30 秒最多 20 次/,
  );
  // 单位统一带数字
  assert.match(
    lib.formatEndpoint(
      endpoint("GET", "/api/x", { markers: ["RateLimit(3, 1000)"] }),
    ),
    /`@RateLimit\(3, 1_000\)` — 限流：每 1 秒最多 3 次/,
  );
  // 大窗口用最大可读单位，而不是十万分钟
  assert.match(
    lib.formatEndpoint(
      endpoint("GET", "/api/x", { markers: ["RateLimit(20, 6000000000)"] }),
    ),
    /`@RateLimit\(20, 6_000_000_000\)` — 限流：每 69.4 天最多 20 次，超出返回 429/,
  );
  assert.match(
    lib.formatEndpoint(
      endpoint("GET", "/api/x", { markers: ["RateLimit(5, 5400000)"] }),
    ),
    /`@RateLimit\(5, 5_400_000\)` — 限流：每 1.5 小时最多 5 次/,
  );
});

test("mergeCalls 合并默认值且用户同名覆盖", () => {
  const merged = lib.mergeCalls([
    { call: "download", method: "POST" },
    "signIn",
  ]);
  assert.equal(merged.find((c) => c.call === "download").method, "POST");
  assert.equal(merged.find((c) => c.call === "signIn").method, "ANY");
  assert.equal(merged.find((c) => c.call === "api.get").method, "GET");
  assert.equal(new Set(merged.map((c) => c.call)).size, merged.length);
});
