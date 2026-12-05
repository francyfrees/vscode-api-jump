import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { generate, serialize } from "../index.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(
  readFileSync(join(here, "../../schema/route-map.schema.json"), "utf8"),
);

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "api-jump-map-"));
  const put = (rel, body) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  put(
    "main.ts",
    [
      "import { NestFactory } from '@nestjs/core'",
      "const EXCLUDED = ['health']",
      "async function bootstrap() {",
      "  const app = await NestFactory.create(AppModule)",
      "  app.setGlobalPrefix('api', { exclude: EXCLUDED })",
      "  await app.listen(3000)",
      "}",
      "bootstrap()",
      "",
    ].join("\n"),
  );
  put(
    "src/users/users.controller.ts",
    [
      "import { Controller, Get, Post } from '@nestjs/common'",
      "// 用户接口",
      "@Controller('users')",
      "export class UsersController {",
      "  @Get()",
      "  list() {}",
      "",
      "  @Get(':id')",
      "  find() {}",
      "",
      "  @Post('batch')",
      "  create() {}",
      "}",
      "",
    ].join("\n"),
  );
  put(
    "src/users/files.controller.ts",
    [
      "import { Controller, Get, Sse } from '@nestjs/common'",
      "@Controller({ path: 'files' })",
      "export class FilesController {",
      "  @Get(['a', 'b'])",
      "  pair() {}",
      "",
      "  @ApiOperation({ summary: '实时事件流' })",
      "  @Sse('events')",
      "  events() {}",
      "}",
      "",
    ].join("\n"),
  );
  put(
    "src/health/health.controller.ts",
    [
      "import { Controller, Get } from '@nestjs/common'",
      "@Controller('health')",
      "export class HealthController {",
      "  @Get()",
      "  check() {}",
      "}",
      "",
    ].join("\n"),
  );
  put(
    "src/users/users.controller.spec.ts",
    "@Controller('nope')\nexport class NopeController { @Get() x() {} }\n",
  );
  return root;
}

function find(map, method, path) {
  return map.endpoints.find((e) => e.method === method && e.path === path);
}

test("生成控制器、路径、行号、前缀排除与 SSE", () => {
  const root = fixture();
  try {
    const map = generate({ root });
    assert.equal(map.version, 1);
    assert.equal(map.globalPrefix, "api");
    assert.equal(map.endpoints.length, 7);
    const users = find(map, "GET", "/api/users");
    assert.equal(users.line, 6);
    assert.equal(users.controller, "UsersController");
    assert.equal(users.file, "src/users/users.controller.ts");
    assert.equal(users.sse, false);
    assert.equal(find(map, "GET", "/api/users/:id").line, 9);
    assert.equal(find(map, "POST", "/api/users/batch").line, 12);
    assert.equal(find(map, "GET", "/api/files/a").line, 5);
    assert.equal(find(map, "GET", "/api/files/b").line, 5);
    assert.equal(find(map, "GET", "/api/files/events").line, 9);
    assert.equal(find(map, "GET", "/api/files/events").sse, true);
    assert.equal(find(map, "GET", "/api/files/events").summary, "实时事件流");
    assert.equal(find(map, "GET", "/health").line, 5);
    assert.equal(find(map, "GET", "/api/health"), undefined);
    assert.equal(
      map.endpoints.some((e) => e.controller === "NopeController"),
      false,
    );
    const usersController = map.controllers.find(
      (c) => c.name === "UsersController",
    );
    assert.equal(usersController.line, 4);
    assert.equal(usersController.basePath, "users");
    assert.equal(
      map.controllers.find((c) => c.name === "FilesController").basePath,
      "files",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("输出稳定且符合 schema", () => {
  const root = fixture();
  try {
    const first = serialize(generate({ root }));
    const second = serialize(generate({ root }));
    assert.equal(first, second);
    assert.ok(first.endsWith("\n"));
    const map = JSON.parse(first);
    for (const key of schema.required) assert.ok(key in map);
    assert.equal(map.version, schema.properties.version.const);
    for (const endpoint of map.endpoints) {
      for (const key of schema.properties.endpoints.items.required)
        assert.ok(key in endpoint, `endpoint.${key}`);
      assert.match(
        endpoint.path,
        new RegExp(schema.properties.endpoints.items.properties.path.pattern),
      );
      assert.ok(Number.isInteger(endpoint.line) && endpoint.line > 0);
    }
    for (const controller of map.controllers) {
      for (const key of schema.properties.controllers.items.required)
        assert.ok(key in controller, `controller.${key}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("默认收集自定义装饰器，按导入来源跳过框架装饰器", () => {
  const root = mkdtempSync(join(tmpdir(), "api-jump-markers-"));
  try {
    const put = (rel, body) => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), body);
    };
    put(
      "src/orders/orders.controller.ts",
      [
        "import { Controller, Get, Post, UseGuards as Guards } from '@nestjs/common'",
        "import { ApiOperation, ApiTags } from '@nestjs/swagger'",
        "import * as swagger from '@nestjs/swagger'",
        "import { AuditLog } from './audit.decorator'",
        "const ROLE = 'finance'",
        "@Controller('orders')",
        "@ApiTags('orders')",
        "@swagger.ApiBearerAuth()",
        "@AuditLog('orders')",
        "export class OrdersController {",
        "  @Get(':id')",
        "  @RequireRole(ROLE)",
        "  find() {}",
        "",
        "  @ApiOperation({ summary: '创建订单' })",
        "  @Guards(RolesGuard)",
        "  @Post()",
        "  @Idempotent()",
        "  @RateLimit(10, 60_000)",
        "  @RequireRole('admin')",
        "  @OAuthScope(orders.write)",
        "  create() {}",
        "}",
        "",
      ].join("\n"),
    );
    const defaults = generate({ root });
    assert.deepEqual(find(defaults, "GET", "/orders/:id").markers, [
      "AuditLog(orders)",
      "RequireRole(finance)",
    ]);
    assert.deepEqual(find(defaults, "POST", "/orders").markers, [
      "AuditLog(orders)",
      "Idempotent",
      "RateLimit(10, 60_000)",
      "RequireRole(admin)",
      "OAuthScope(orders.write)",
    ]);
    assert.equal(find(defaults, "POST", "/orders").summary, "创建订单");

    const only = generate({ root, markers: ["AuditLog"] });
    assert.deepEqual(find(only, "GET", "/orders/:id").markers, [
      "AuditLog(orders)",
    ]);
    assert.deepEqual(find(only, "POST", "/orders").markers, [
      "AuditLog(orders)",
    ]);

    const cli = join(here, "../index.mjs");
    const result = spawnSync(
      process.execPath,
      [
        cli,
        "--root",
        root,
        "--out",
        "out/map.json",
        "--markers",
        "AuditLog",
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const fromCli = JSON.parse(
      readFileSync(join(root, "out/map.json"), "utf8"),
    );
    assert.deepEqual(find(fromCli, "GET", "/orders/:id").markers, [
      "AuditLog(orders)",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--prefix 覆盖自动解析的前缀", () => {
  const root = fixture();
  try {
    const map = generate({ root, prefix: "/v2/" });
    assert.equal(map.globalPrefix, "v2");
    assert.ok(find(map, "GET", "/v2/users"));
    assert.ok(find(map, "GET", "/health"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI 写出相对 root 的地图文件", () => {
  const root = fixture();
  try {
    const cli = join(here, "../index.mjs");
    const result = spawnSync(
      process.execPath,
      [cli, "--root", root, "--out", "out/map.json"],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /wrote/);
    const map = JSON.parse(readFileSync(join(root, "out/map.json"), "utf8"));
    assert.equal(map.endpoints.length, 7);
    assert.equal(map.globalPrefix, "api");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
