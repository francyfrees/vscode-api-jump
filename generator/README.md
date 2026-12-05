# api-jump-map：NestJS 参考生成器

给 [API Jump](../README.md) 生成 JSON 路由地图的可选工具。解析 TypeScript/JavaScript 写的 NestJS 控制器，输出与 `schema/route-map.schema.json` 一致的契约。

**它不进插件包**：插件运行时只读 JSON，不需要 Node 依赖或 TypeScript。

## 用法

```bash
cd generator
npm install
node index.mjs --root /path/to/repo --markers AuditLog,RequireRole,RateLimit
```

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--root <dir>` | 当前目录 | 仓库根；输出的 `file` 相对它 |
| `--out <file>` | `docs/ai/project-map.json` | 相对 `--root`，也可以写绝对路径 |
| `--include <glob>` | `**/*.controller.ts` | 控制器文件匹配 |
| `--prefix <path>` | 从 `setGlobalPrefix` 读取 | 显式覆盖全局前缀；空串表示没有前缀 |
| `--markers <names>` | 全部 | 推荐显式声明：逗号分隔的业务装饰器名，只收集这些名字 |

**推荐手动声明。** 用 `--markers` 列出项目自己的业务装饰器，输出稳定、可审查，不会把第三方包或框架的装饰器带进来。名字就是源码里 `@` 后面的部分，不带参数，例如 `@RequireRole('admin')` 写 `RequireRole`。

不传 `--markers` 时会收集控制器类和方法上的所有自定义装饰器，适合先跑一遍看项目里有哪些标记；长期使用不建议依赖这个模式。无论哪种模式，来自 `@nestjs/common`、`@nestjs/swagger` 的导入（`@Controller`、`@Get`、`@UseGuards`、`@ApiTags` 等）都会按框架能力跳过。装好扩展再跑生成器，悬停里就能看到这些标记；扩展内置了一些常见名字的说明，其他名字显示 `@Name`，可在设置里补文案。

也可以当作普通脚本调用：

```js
import { generate, serialize } from './index.mjs'

const map = generate({ root: process.cwd(), prefix: 'api', markers: ['Public', 'RequireRole'] })
console.log(serialize(map))
```

## 解析规则

1. 扫描 `@Controller('x')` 或 `@Controller({ path: 'x' })`；
2. 在 `main.ts`、`app.setup.ts`、`*.setup.ts` 里找 `setGlobalPrefix('api', { exclude })`；同一个文件里的顶层常量也能求值（如 `setGlobalPrefix('api', { exclude: WELL_KNOWN })`）；
3. 方法装饰器 `@Get/@Post/@Put/@Patch/@Delete/@All/@Head/@Options/@Sse`，支持 `@Get()` 空路径与 `@Get(['a', 'b'])` 多路径；`@Sse` 记为 `GET` 且 `sse: true`；
4. 行号取方法名所在行（从 1 开始）；文件路径相对 `--root`，使用 POSIX 分隔符；
5. 跳过 `node_modules`、`dist`、`.git`、`coverage`、`test`/`tests`/`__tests__`/`e2e` 目录与 `*.spec.*`、`*.test.*`、`*.d.ts`；
6. 输出按路径、方法、控制器、行号稳定排序，`JSON.stringify(payload, null, 2) + '\n'`，没有时间戳；
7. `@ApiOperation({ summary })` 写进 `summary`；类和方法上的装饰器写进 `markers`，推荐用 `--markers` 显式声明业务名字（不传则收集所有非框架装饰器），类上的标记合并进该控制器所有接口，参数能静态求值时保留值；`permissions` 第一版不解析，契约里它是可选项；
8. 找到多处 `setGlobalPrefix` 时取第一处并在 stderr 提示，可用 `--prefix` 覆盖。

## 与项目自己的生成脚本的关系

这个生成器面向**普通 NestJS 项目**，只保证插件需要的必填字段；更完整的生产端（权限、菜单、种子等）可以由项目自己的脚本实现。两者不复用代码、不互相依赖；**JSON 契约才是共享边界**。生产端可以替换，插件不必懂 Nest。

## 已知限制

- 控制器和路由装饰器的 import 别名不认（`import { Controller as C }`、`import { Get as Fetch }`）；标记过滤支持别名；
- 只求值同一个文件里的顶层字符串常量，跨文件常量求不出；
- 可选段 `:id?`、通配符、正则约束原样写进 `path`，由插件的匹配规则处理；
- 标记参数只求值同文件顶层常量、字符串、数字与数组；`Role.ADMIN`、函数调用等表达式保留源码文本；
- 不传 `--markers` 时，`@nestjs/throttler` 等非 common/swagger 包的装饰器也会进来，所以推荐显式声明名单；
- 其他后端语言需要按契约自己写生产端。

## 测试

```bash
npm test
```

夹具在临时目录里创建，不依赖本仓库之外的源码。
