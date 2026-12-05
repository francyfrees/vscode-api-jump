# api-jump-map：NestJS 参考生成器

给 [API Jump](../README.md) 生成 JSON 路由地图的可选工具。解析 TypeScript/JavaScript 写的 NestJS 控制器，输出与 `schema/route-map.schema.json` 一致的契约。

**它不进插件包**：插件运行时只读 JSON，不需要 Node 依赖或 TypeScript。

## 用法

```bash
cd generator
npm install
node index.mjs --root /path/to/repo
```

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--root <dir>` | 当前目录 | 仓库根；输出的 `file` 相对它 |
| `--out <file>` | `docs/ai/project-map.json` | 相对 `--root`，也可以写绝对路径 |
| `--include <glob>` | `**/*.controller.ts` | 控制器文件匹配 |
| `--prefix <path>` | 从 `setGlobalPrefix` 读取 | 显式覆盖全局前缀；空串表示没有前缀 |

也可以当作普通脚本调用：

```js
import { generate, serialize } from './index.mjs'

const map = generate({ root: process.cwd(), prefix: 'api' })
console.log(serialize(map))
```

## 解析规则

1. 扫描 `@Controller('x')` 或 `@Controller({ path: 'x' })`；
2. 在 `main.ts`、`app.setup.ts`、`*.setup.ts` 里找 `setGlobalPrefix('api', { exclude })`；同一个文件里的顶层常量也能求值（如 `setGlobalPrefix('api', { exclude: WELL_KNOWN })`）；
3. 方法装饰器 `@Get/@Post/@Put/@Patch/@Delete/@All/@Head/@Options/@Sse`，支持 `@Get()` 空路径与 `@Get(['a', 'b'])` 多路径；`@Sse` 记为 `GET` 且 `sse: true`；
4. 行号取方法名所在行（从 1 开始）；文件路径相对 `--root`，使用 POSIX 分隔符；
5. 跳过 `node_modules`、`dist`、`.git`、`coverage`、`test`/`tests`/`__tests__`/`e2e` 目录与 `*.spec.*`、`*.test.*`、`*.d.ts`；
6. 输出按路径、方法、控制器、行号稳定排序，`JSON.stringify(payload, null, 2) + '\n'`，没有时间戳；
7. `@ApiOperation({ summary })` 写进 `summary`；`permissions` 与 `markers` 第一版不解析，契约里它们是可选项；
8. 找到多处 `setGlobalPrefix` 时取第一处并在 stderr 提示，可用 `--prefix` 覆盖。

## 与项目自己的生成脚本的关系

这个生成器面向**普通 NestJS 项目**，只保证插件需要的必填字段；更完整的生产端（权限、标记、SSE、菜单、种子等）可以由项目自己的脚本实现。两者不复用代码、不互相依赖；**JSON 契约才是共享边界**。生产端可以替换，插件不必懂 Nest。

## 已知限制

- 只解析装饰器名，不解析 import 别名（`import { Controller as C }` 认不出）；
- 只求值同一个文件里的顶层字符串常量，跨文件常量求不出；
- 可选段 `:id?`、通配符、正则约束原样写进 `path`，由插件的匹配规则处理；
- 其他后端语言需要按契约自己写生产端。

## 测试

```bash
npm test
```

夹具在临时目录里创建，不依赖本仓库之外的源码。
