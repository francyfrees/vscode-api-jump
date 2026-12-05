# 🚀 API Jump

[![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.80-007ACC?logo=visualstudiocode&logoColor=white)](https://code.visualstudio.com/)
[![License](https://img.shields.io/github/license/francyfrees/vscode-api-jump)](LICENSE)
[![Release](https://img.shields.io/github/v/release/francyfrees/vscode-api-jump)](https://github.com/francyfrees/vscode-api-jump/releases)

给 Vue / React / 原生 TypeScript / JavaScript 里的 API 路径加两个能力：**悬停看完整接口信息、Cmd + 点击跳到控制器方法**。`api.get('/orders')`、`` `${BASE}/${id}/refund` ``、`request({ url })` 都能识别。插件只读一份 JSON 地图，不限制后端语言。

![悬停查看完整接口信息](docs/hover.png)

![Cmd+点击跳到控制器方法](docs/jump.png)

## 🎯 为什么

确认一个前端调用，通常要启动服务、开 Swagger、全局搜路径、猜控制器，再切回来。找路由不是偶发操作：联调、改字段、排查报错、补权限，每人每天 10 次左右。项目越大，接口越多、路径越绕，单次越慢，累积成本越高：

| 情况                                       | ⏱️ 找到控制器要多久 |
| ------------------------------------------ | ------------------- |
| 路径是完整字面量、控制器按资源命名         | 10–30 秒         |
| 要开 Swagger / 看 Network 才能确定完整 URL | 1–3 分钟         |
| 路径是模板拼接、又跨模块复用               | 2–5 分钟         |
| 控制器名和路由对不上，或有多个候选         | 5–10 分钟        |

按每天 10 次、单次 2 分钟、10 人团队、每年 250 个工作日估算：

> 2 分钟 × 10 次 × 10 人 × 250 天 ≈ **833 小时/年**

相当于 104 个工作日，或 5 个月的人力。路径越难找，这个数字越高。

API Jump 用一份从后端路由生成的地图，把路径和控制器方法连起来：悬停就能看到方法、完整路径、接口描述、控制器、权限和装饰器，**多数场景到这一步就解决了**；要看实现时再 `Cmd + 点击` 落到方法。确认一次只要一两秒，不用起服务、不用搜索、不用离开 VS Code。

## ✨ 功能

| 能力         | 触发方式                                       | 效果                                                                         |
| ------------ | ---------------------------------------------- | ---------------------------------------------------------------------------- |
| 🖱️ 悬停      | 鼠标停在路径字符串上                           | 方法、完整路径、说明、控制器、文件与行号、权限、装饰器；SSE 显示 `GET (SSE)` |
| ⌘ 跳转       | `Cmd + 点击`（Windows/Linux 为 `Ctrl + 点击`） | 打开控制器方法；同一路径多个命中时打开 Peek 列表                             |
| 🔔 过期提醒  | 保存、删除或重命名地图里的后端文件             | 状态栏提示；悬停列出文件；点击运行生成命令                                   |
| ⚡ 一键生成  | 点击状态栏，或执行 `API Jump: 生成路由地图`    | 复用 `API Jump` 终端运行 `apiJump.generateCommand`                           |

## 🧭 适用范围

- 🖥️ **前端**：Vue / React / TS / JS。
- 🧱 **后端**：不限语言，能生成地图即可；NestJS 可直接用 [generator/](generator/)。
- 💻 **只在 VS Code 内**：没有 IntelliJ / JetBrains 版本；跳转要求后端源码在当前工作区。

## ⚡ 快速开始

1. 生成地图（项目自己的脚本，输出 `docs/ai/project-map.json`）：

```bash
npm run api-map
```

2. 安装扩展：`./build.sh`，或从 [Releases](https://github.com/francyfrees/vscode-api-jump/releases) 下载 vsix；然后执行 `Developer: Reload Window`。

3. 用 VS Code 打开仓库根目录，悬停或 `Cmd + 点击`前端路径。

没有现成脚本：

- 普通 NestJS 项目：

```bash
cd generator
npm install
node index.mjs --root /path/to/your/repo
```

- 其他后端：按[地图契约](#-地图契约)写一个生产端。

命令面板：

- `API Jump: 重新读取路由地图`：只清缓存重读 JSON。
- `API Jump: 生成路由地图`：在可见终端运行 `apiJump.generateCommand`。

## ⚙️ 配置

| 配置                         | 默认值                                                                                    | 说明                                                 |
| ---------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `apiJump.mapFile`            | `docs/ai/project-map.json`                                                                | 相对工作区根目录，也支持绝对路径                     |
| `apiJump.apiPrefix`          | `""`                                                                                      | 留空 = 用地图里的 `globalPrefix`；显式填写时以它为准 |
| `apiJump.include`            | `["**/src/api/**", "**/src/views/**", "**/src/core/**"]`                                  | 只在这些文件生效                                     |
| `apiJump.exclude`            | `["**/node_modules/**", "**/dist/**", "**/__tests__/**", "**/*.spec.ts", "**/*.test.ts"]` | 优先于 `include`                                     |
| `apiJump.calls`              | `api.*`、`http.*`、`download`、`fetchBlob`                                                | 路径出现在哪些调用里，见下                           |
| `apiJump.factories`          | `["crudApi", "treeApi"]`                                                                  | 产出标准端点组的工厂函数                             |
| `apiJump.markerDescriptions` | 见下                                                                                      | 装饰器的说明，与默认合并                             |
| `apiJump.generateCommand`    | `""`                                                                                      | 点击状态栏/命令时在终端运行；留空只提示              |
| `apiJump.staleGlobs`         | `[]`                                                                                      | 额外监听的文件；地图里的控制器文件自动监听           |
| `apiJump.maxResults`         | `10`                                                                                      | 悬停最多列出的匹配接口数                             |

### 🔌 自定义请求封装

默认认 `api.get/post/put/patch/delete`、`http.*`、`download`、`fetchBlob`。用户配置与默认合并：

```json
{
  "apiJump.calls": ["signIn"]
}
```

`signIn('/auth/login', body)` 即可悬停/跳转。方法从名字最后一段推导，推导不出时匹配任意方法。

需要参数位置/方法来源：

```json
{
  "apiJump.calls": [{ "call": "request", "arg": 1, "methodArg": 2 }]
}
```

`request(body, '/auth/logout', 'POST')` 就按第 1 个参数取路径、第 2 个参数取方法。

对象参数 `request({ url, method })`：

```json
{
  "apiJump.calls": ["request"]
}
```

```ts
return request({
  url: "/system/auth/checkLogin",
  method: "post",
  data,
});
```

悬停/点击 `'/system/auth/checkLogin'` 即可；`method` 会覆盖推导结果。注意 `authCheckLoginPost(data)` 调用点本身没有路径字符串，仍不识别。

### 🏭 工厂函数

`crudApi('/iam/positions')`、`treeApi('/iam/depts')` 会展开成一组端点：

- `crud`：`GET/POST base`、`GET/PUT/DELETE base/:p`、`POST base/batch-delete`、`GET base/export`
- `tree`：`GET/POST base`、`GET/PUT/DELETE base/:p`

```json
{
  "apiJump.factories": [{ "call": "listApi", "kind": "list" }]
}
```

### 🏷️ 装饰器

悬停显示地图里的 `markers`，名称由生产端决定。参考生成器推荐用 `--markers` 显式声明业务装饰器；不传则收集所有自定义装饰器。下面这些扩展内置了说明，其他名字只显示 `@Name`，可在设置里覆盖或补充。建议写在 `.vscode/settings.json`，团队成员共享；键不带 `@`，带参数时只写括号前的名字。

| 装饰器            | 说明                                               |
| ----------------- | -------------------------------------------------- |
| `@Public`         | 无需登录                                           |
| `@PlatformOnly`   | 仅平台级操作                                       |
| `@HomeTenant`     | 固定在调用者本人的租户内                           |
| `@RequireFeature` | 需开启对应功能开关                                 |
| `@Idempotent`     | 防重复提交：短时间内相同请求返回 429               |
| `@RequireRole`    | 需具备指定角色                                     |
| `@OAuthScope`     | 需具备对应 OAuth scope                             |
| `@RateLimit`      | 限流：窗口（毫秒）内最多调用指定次数，超出返回 429 |
| `@Sensitive`      | 操作日志脱敏字段                                   |

```json
{
  "apiJump.markerDescriptions": {
    "AuditLog": "会写入操作日志",
    "Sensitive": "操作日志里隐藏该字段"
  }
}
```

带参数的装饰器保留参数，数字按 `60_000` 分组；`RateLimit` 会换算成「每 1 分钟最多 N 次」。不认识的只显示 `@Name`。

## 🔔 地图过期

保存、删除或重命名地图里的后端文件时，状态栏出现 `API Jump: 地图过期`；悬停状态栏列出文件，点击运行 `apiJump.generateCommand`。地图更新后提示自动消失。

![地图过期提醒](docs/stale.png)

```json
{
  "apiJump.generateCommand": "npm run api-map",
  "apiJump.staleGlobs": ["**/src/server/bootstrap.ts", "**/src/shared/**/*.ts"]
}
```

`staleGlobs` 用于地图没覆盖的共享文件；新增的控制器文件也要写进去才会监听。`generateCommand` 留空时只提示、不执行，只在你点击时运行。

<details>
<summary>空保存 / 只 touch 为什么不提示？</summary>

按文件 mtime 触发，但会比对内容哈希：地图加载时给源码拍一份指纹，保存后内容没变就不提示；改了注释仍会提示。地图生成之后又被改过的文件不记录基线，重新生成一次后才按内容判断。

状态栏 tooltip 延迟由 VS Code 的 `workbench.hover.delay` 控制，macOS 默认 1500ms，可以调小。

</details>

## 📋 前端写法与支持范围

| 写法                | 示例                                                               | 支持情况                                             |
| ------------------- | ------------------------------------------------------------------ | ---------------------------------------------------- |
| 字面量              | `api.get("/orders")`                                               | ✅                                                   |
| 同文件常量          | `const ORDERS = "/orders"; api.get(ORDERS)`                        | ✅                                                   |
| 模板插值            | ``api.get(`${ORDERS}/${id}`)``                                     | ✅ 常量与动态段                                      |
| 查询串 / params     | `api.get("/orders?status=paid")`、`api.get("/orders", { params })` | ✅ 查询串会去掉                                      |
| 自定义封装          | `signIn("/auth/login")`                                            | ✅ 配 `apiJump.calls`                                |
| 参数位置 / 方法来源 | `request(body, "/auth/logout", "POST")`                            | ✅ 配 `apiJump.calls`                                |
| 对象参数            | `request({ url: "/orders", method: "GET" })`                       | ✅ 只读顶层 `url`；调用名要配 `apiJump.calls`        |
| 工厂                | `crudApi("/users")`                                                | ✅ 配 `apiJump.factories`                            |
| axios baseURL       | 源码 `/orders`，baseURL `/api`                                     | ✅ 用地图 `globalPrefix` 或 `apiJump.apiPrefix` 补全 |
| 字符串拼接 / join   | `api.get(BASE + "/" + id)`、`api.get([BASE, id].join("/"))`        | ❌ 不解析                                            |
| 函数生成            | `api.get(makeUrl(id))`                                             | ❌ 不解析                                            |
| SDK 方法            | `usersApi.getUser(id)`                                             | ❌ 源码里没有路径字符串                              |
| 可选链 / 下标       | `api.get?.("/x")`、`api["get"]("/x")`                              | ❌ 不解析                                            |

✅ / ⚠️ 覆盖常见项目的绝大多数写法；❌ 的暂不处理，属于低收益或高成本边界。

<details>
<summary>为什么不支持剩下几种？</summary>

- **字符串拼接 / `join`**：现代代码更常用模板字符串；加表达式求值容易误判。
- **函数生成路径**：要追函数返回值甚至跨文件；调用点少，路径通常还能在包装函数里悬停。
- **SDK 方法**：调用点没有路径字符串，需要跨文件索引或类型分析。
- **可选链 / 下标**：出现频率低，改成普通调用即可。

扩展是轻量词法扫描，不引入 TypeScript 语言服务或跨文件索引，所以有意留了这些边界。

</details>

### 🧮 路径里的变量怎么算

```ts
const BASE = "/orders";
api.post(`${BASE}/${id}/refund`);
```

- 同文件顶层 `BASE` 直接读值；
- `${id}` 用占位段 `:p` 代替；
- 结果 `/orders/:p/refund`，和后端 `/api/orders/:id/refund` 段数对上、固定段一致就命中。

`:p` 和后端 `:id`、`:id(\d+)` 一样表示动态段。同文件常量支持 `const`、`export const`、`as const` 和无插值模板。

## 📄 地图契约

JSON 结构（完整定义见 `schema/route-map.schema.json`）：

```json
{
  "version": 1,
  "globalPrefix": "api",
  "controllers": [
    {
      "name": "OrdersController",
      "file": "apps/server/src/modules/orders/orders.controller.ts",
      "line": 27,
      "basePath": "/orders"
    }
  ],
  "endpoints": [
    {
      "method": "POST",
      "path": "/api/orders/:id/refund",
      "sse": false,
      "controller": "OrdersController",
      "file": "apps/server/src/modules/orders/orders.controller.ts",
      "line": 58,
      "summary": "订单退款；按支付渠道原路退回，重复提交返回 429",
      "permissions": ["orders.refund"],
      "permissionMode": "any",
      "markers": ["Idempotent", "RequireRole(finance)", "RateLimit(10, 60_000)"]
    }
  ]
}
```

- 必填：`version`、`endpoints[].method/path/file/line`。
- 可选：`globalPrefix`、`controllers`、`sse`、`summary`、`permissions`、`permissionMode`、`markers`。
- `file` 相对仓库根，`line` 从 1 开始，指向方法声明。
- `permissionMode`：`any` / `all` / `none`。

## 🛠️ 参考生成器

`generator/` 是普通 NestJS 项目的生产端，Node + TypeScript，**不进插件包**：

```bash
node generator/index.mjs --root . --out docs/ai/project-map.json \
  --markers AuditLog,RequireRole,RateLimit
```

它解析 `@Controller` 与 `@Get/@Post/@Put/@Patch/@Delete/@All/@Head/@Options/@Sse`，支持多路径、空路径、`setGlobalPrefix`，跳过测试与 `node_modules`。**推荐用 `--markers` 显式声明业务装饰器**；不传时会收集所有自定义装饰器（`@nestjs/common` / `@nestjs/swagger` 导入的框架装饰器自动跳过）。详见 [generator/README.md](generator/README.md)。

## ⚠️ 注意事项

- 参考生成器推荐用 `--markers` 显式声明业务装饰器；不传时其他包的装饰器也会进来。
- 常量只读**同文件顶层**；跨文件 `import` 不自动解析。
- 对象参数只读顶层 `url`；`request(opts)`、spread、嵌套 `url`、包装函数调用点不支持。
- 后端可选段 `:id?`、通配符按普通动态段处理；路径大小写敏感。
- 地图只包含生成时的接口；跳转要求后端文件在当前工作区。

## 💻 开发

```bash
npm test          # 插件纯逻辑测试
./package.sh      # 只打包
./build.sh        # 打包并安装到本地 VS Code

cd generator
npm install
node --test       # 参考生成器测试
```

- `extension.js` 只做 VS Code 接线：provider、缓存、文件监视、命令。
- `lib.js` 是纯函数，不 `require('vscode')`，测试直接覆盖。
- `generator/` 是独立 Node 工具，不参与 vsix 打包。

发布：打 `v*` tag 触发 GitHub Actions，跑测试、打包 vsix 并附到 Release。

## 📜 License

[MIT](LICENSE) © 2026 mingliangqiang
