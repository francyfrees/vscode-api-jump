/* eslint-disable @typescript-eslint/no-require-imports -- VS Code 扩展宿主只加载 CommonJS */
// 前端 API 路径的悬停与 Cmd+点击跳转：读工作区根目录下的 JSON 路由地图（默认 docs/ai/project-map.json），
// 在配置的调用参数里匹配后端接口。平时只读本地文件；只有点击状态栏或“生成路由地图”命令时，
// 才在可见终端里执行用户配置的生成命令（apiJump.generateCommand）。
"use strict";
const vscode = require("vscode");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const lib = require("./lib");

const SELECTOR = [
  { language: "typescript" },
  { language: "javascript" },
  { language: "vue" },
  { language: "typescriptreact" },
  { language: "javascriptreact" },
];
const OUTPUT_NAME = "API Jump";
const TERMINAL_NAME = "API Jump";

let output;
let extensionContext;
let statusBar;
const mapCache = new Map();
const hitCache = new Map();
const watchers = new Map();
const sourceFiles = new Map();
const sourceWatchers = new Map();
const terminals = new Map();
// root → 地图里列出的、已经变更的后端文件（绝对路径）；用于精确到控制器的悬停提示
const staleFiles = new Map();
// root → 无法归属到具体控制器的变更（地图缺失、staleGlobs 里的共享文件等）
const staleGeneral = new Set();
// root → staleGlobs 命中、但不在地图里的文件（tooltip 里列出来）
const staleExtraFiles = new Map();
const reported = new Set();

/**
 * 用户在设置里显式写下的值（Folder → Workspace → User，取最具体的一层），
 * 不取 package.json 的默认值；默认值以 lib.js 为准，避免两处文案不同步。
 */
function configured(cfg, key, fallback) {
  const inspected = cfg.inspect(key);
  const value =
    inspected?.workspaceFolderValue ??
    inspected?.workspaceValue ??
    inspected?.globalValue;
  return value === undefined ? fallback : value;
}

/** 对象设置按作用域逐层合并（User → Workspace → Folder），同样忽略 package.json 的默认值。 */
function configuredObject(cfg, key) {
  const inspected = cfg.inspect(key) ?? {};
  const plain = (value) =>
    value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    ...plain(inspected.globalValue),
    ...plain(inspected.workspaceValue),
    ...plain(inspected.workspaceFolderValue),
  };
}

/** 当前设置；数组写坏时退回默认，避免设置错误让扩展静默失效。 */
function config() {
  const cfg = vscode.workspace.getConfiguration("apiJump");
  const list = (value, fallback) =>
    Array.isArray(value)
      ? value.filter((x) => typeof x === "string" && x)
      : fallback;
  return {
    mapFile: cfg.get("mapFile", "docs/ai/project-map.json"),
    apiPrefix: cfg.get("apiPrefix", ""),
    include: list(
      configured(cfg, "include", lib.DEFAULT_INCLUDE),
      lib.DEFAULT_INCLUDE,
    ),
    exclude: list(
      configured(cfg, "exclude", lib.DEFAULT_EXCLUDE),
      lib.DEFAULT_EXCLUDE,
    ),
    calls: lib.mergeCalls(configured(cfg, "calls", [])),
    factories: lib.mergeFactories(configured(cfg, "factories", [])),
    constants: configuredObject(cfg, "constants"),
    markerDescriptions: {
      ...lib.DEFAULT_MARKER_DESCRIPTIONS,
      ...configuredObject(cfg, "markerDescriptions"),
    },
    // 地图里的控制器文件已经自动监听；这里只放额外文件（共享权限常量、全局前缀配置等）
    staleGlobs: list(configured(cfg, "staleGlobs", []), []),
    generateCommand: String(cfg.get("generateCommand", "") || "").trim(),
    maxResults: Math.max(1, Number(cfg.get("maxResults", 10)) || 10),
  };
}

function clearCaches() {
  mapCache.clear();
  hitCache.clear();
  reported.clear();
}

/** 内容指纹：区分“真改了内容”和“只是保存/碰了 mtime”。 */
function sha1(text) {
  return crypto
    .createHash("sha1")
    .update(text.replace(/^﻿/, ""), "utf8")
    .digest("hex");
}

function disposeWatchers() {
  for (const watcher of watchers.values()) watcher.dispose();
  watchers.clear();
}

function disposeSourceWatchers() {
  for (const list of sourceWatchers.values())
    for (const watcher of list) watcher.dispose();
  sourceWatchers.clear();
}

function isStaleRoot(root) {
  return staleGeneral.has(root) || (staleFiles.get(root)?.size ?? 0) > 0;
}

function anyStale() {
  return (
    staleGeneral.size > 0 || [...staleFiles.values()].some((set) => set.size)
  );
}

function staleState(root) {
  return {
    files: staleFiles.get(root) ?? new Set(),
    general: staleGeneral.has(root),
  };
}

/** 状态栏 tooltip：列出比地图新的文件；地图缺失时单独说明。 */
function staleTooltip(command) {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const multi = folders.length > 1;
  const entries = [];
  let missing = false;
  for (const folder of folders) {
    const root = folder.uri.fsPath;
    const files = staleFiles.get(root) ?? new Set();
    const extra = staleExtraFiles.get(root) ?? new Set();
    const general = staleGeneral.has(root);
    if (!files.size && !extra.size && !general) continue;
    // 无法归属到具体接口、且没有文件名可列（地图缺失或读不出来）
    if (general && !files.size && !extra.size) missing = true;
    const rel = (abs) => {
      const value = path.relative(root, abs).split(path.sep).join("/");
      return value && !value.startsWith("..") ? value : abs;
    };
    for (const file of files)
      entries.push({ folder, text: `\`${rel(file)}\`` });
    for (const file of extra)
      if (!files.has(file))
        entries.push({
          folder,
          text: `\`${rel(file)}\`（无法定位到具体接口）`,
        });
  }

  const md = new vscode.MarkdownString();
  const shown = entries.slice(0, 5);
  if (shown.length) {
    md.appendMarkdown("**地图过期**：以下文件比地图新\n\n");
    let current = null;
    for (const entry of shown) {
      if (multi && entry.folder !== current) {
        current = entry.folder;
        md.appendMarkdown(`**${entry.folder.name}**\n\n`);
      }
      md.appendMarkdown(`- ${entry.text}\n`);
    }
    if (entries.length > shown.length)
      md.appendMarkdown(`- 等 ${entries.length} 个文件\n`);
    md.appendMarkdown("\n");
  } else if (missing) {
    md.appendMarkdown(
      `**路由地图缺失或无法读取**：\`${config().mapFile}\`\n\n`,
    );
  }
  md.appendMarkdown(
    command
      ? `点击运行：\`${command.replaceAll("`", "\\`")}\``
      : "请先在设置里配置 `apiJump.generateCommand`。",
  );
  return md;
}

/** 只改状态栏显隐，不触发任何检查。 */
function refreshStatus() {
  if (!statusBar) return;
  if (!anyStale()) {
    statusBar.hide();
    return;
  }
  statusBar.tooltip = staleTooltip(config().generateCommand);
  statusBar.show();
}

/** 整体替换一个根目录的过期状态（检查结束时用，避免中途多次刷新）。 */
function replaceStale(root, files, general, extra = new Set()) {
  if (files.size) staleFiles.set(root, files);
  else staleFiles.delete(root);
  if (extra.size) staleExtraFiles.set(root, extra);
  else staleExtraFiles.delete(root);
  if (general || extra.size) staleGeneral.add(root);
  else staleGeneral.delete(root);
  refreshStatus();
}

function clearStale(root) {
  staleFiles.delete(root);
  staleExtraFiles.delete(root);
  staleGeneral.delete(root);
  refreshStatus();
}

function addStaleFile(root, file) {
  const files = staleFiles.get(root) ?? new Set();
  files.add(file);
  staleFiles.set(root, files);
  refreshStatus();
}

/** 内容和地图生成时一致：撤掉这个文件的过期标记。 */
function removeStaleFile(root, file) {
  const files = staleFiles.get(root);
  if (!files?.delete(file)) return;
  if (files.size) staleFiles.set(root, files);
  else staleFiles.delete(root);
  refreshStatus();
}

function addStaleGeneral(root) {
  staleGeneral.add(root);
  refreshStatus();
}

function addStaleExtra(root, file) {
  const files = staleExtraFiles.get(root) ?? new Set();
  files.add(file);
  staleExtraFiles.set(root, files);
  staleGeneral.add(root);
  refreshStatus();
}

/** 输出通道只记一次同类错误，避免每次悬停刷屏。 */
function report(message) {
  if (!output) return;
  const key = String(message);
  if (reported.has(key)) return;
  reported.add(key);
  output.appendLine(`API Jump: ${key}`);
}

/** 文件的所属工作区与相对路径；非 file scheme、工作区外、未打开工作区时返回 null。 */
function fileInfo(document) {
  if (document.uri.scheme !== "file") return null;
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (!folder) return null;
  const rel = path
    .relative(folder.uri.fsPath, document.uri.fsPath)
    .split(path.sep)
    .join("/");
  return { folder, root: folder.uri.fsPath, rel };
}

function included(rel, settings) {
  if (settings.exclude.some((glob) => lib.matchGlob(rel, glob))) return false;
  return (
    !settings.include.length ||
    settings.include.some((glob) => lib.matchGlob(rel, glob))
  );
}

function mapPath(root, settings) {
  return path.isAbsolute(settings.mapFile)
    ? settings.mapFile
    : path.join(root, settings.mapFile);
}

/** 工作区内的地图用文件监视器；工作区外或绝对路径由普通的 FS 事件兜底。 */
function ensureWatcher(root, abs) {
  if (watchers.has(abs)) return;
  const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root));
  const settings = config();
  const pattern =
    folder && !path.isAbsolute(settings.mapFile)
      ? new vscode.RelativePattern(folder, settings.mapFile)
      : new vscode.RelativePattern(
          vscode.Uri.file(path.dirname(abs)),
          path.basename(abs),
        );
  const watcher = vscode.workspace.createFileSystemWatcher(pattern);
  const invalidate = () => {
    mapCache.delete(root);
    hitCache.clear();
  };
  const recheck = () => {
    invalidate();
    const current = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root));
    if (current) void checkStaleSources(root, current);
    else clearStale(root);
  };
  // 重新生成后复查一次（生成期间可能又有源码改动）；地图被删掉则重新提示
  watcher.onDidChange(recheck);
  watcher.onDidCreate(recheck);
  watcher.onDidDelete(() => {
    invalidate();
    addStaleGeneral(root);
  });
  watchers.set(abs, watcher);
  extensionContext?.subscriptions.push(watcher);
}

/** 读取并缓存地图：按 mtime 失效；缺失或损坏时返回错误，查询方静默降级。 */
function getMap(root, quiet = false) {
  const settings = config();
  const abs = mapPath(root, settings);
  ensureWatcher(root, abs);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    const entry = { abs, error: `map not found: ${abs}` };
    mapCache.set(root, entry);
    if (!quiet) report(entry.error);
    return entry;
  }
  const cached = mapCache.get(root);
  if (cached && cached.abs === abs && cached.mtimeMs === stat.mtimeMs)
    return cached;
  let raw;
  try {
    raw = fs.readFileSync(abs, "utf8");
  } catch (err) {
    const entry = { abs, error: `cannot read ${abs}: ${err.message}` };
    mapCache.set(root, entry);
    if (!quiet) report(entry.error);
    return entry;
  }
  const parsed = lib.parseMap(raw);
  const entry = parsed.error
    ? { abs, mtimeMs: stat.mtimeMs, error: `${parsed.error} (${abs})` }
    : {
        abs,
        mtimeMs: stat.mtimeMs,
        ...parsed,
        index: lib.buildIndex(parsed.map),
      };
  if (!entry.error) entry.hashes = loadHashes(root, entry);
  mapCache.set(root, entry);
  if (entry.error && !quiet) report(entry.error);
  return entry;
}

/**
 * 地图里列出的后端文件（控制器等）的绝对路径。
 * 与语言、框架、目录约定无关：生产端写了哪些 file，就监听哪些。
 */
function sourceFilesOf(root, loaded) {
  const cached = sourceFiles.get(root);
  if (cached && cached.abs === loaded.abs && cached.mtimeMs === loaded.mtimeMs)
    return cached.files;
  const files = new Set();
  const add = (rel) => {
    if (typeof rel !== "string" || !rel) return;
    files.add(path.isAbsolute(rel) ? rel : path.join(root, rel));
  };
  for (const controller of loaded.map?.controllers ?? []) add(controller.file);
  for (const endpoint of loaded.map?.endpoints ?? []) add(endpoint.file);
  sourceFiles.set(root, {
    abs: loaded.abs,
    mtimeMs: loaded.mtimeMs,
    files,
  });
  return files;
}

/**
 * 地图加载时给源码拍一份内容指纹。只拍 mtime 不晚于地图的文件：
 * 地图生成之后又被改过的，内容可能已经和地图不一致，不能当基线。
 */
async function loadHashes(root, loaded) {
  const hashes = new Map();
  const mapTime = loaded.mtimeMs ?? 0;
  for (const file of sourceFilesOf(root, loaded)) {
    try {
      const stat = await fs.promises.stat(file);
      if (stat.mtimeMs > mapTime) continue;
      hashes.set(file, sha1(await fs.promises.readFile(file, "utf8")));
    } catch {
      // 删了或读不到：交给 mtime 检查处理
    }
  }
  return hashes;
}

/**
 * 启动或配置变化时检查一次：地图里列出的文件是否比地图新。
 * 只 stat，不解析源码；结果只影响状态栏与悬停提示。
 */
async function checkStaleSources(root, folder) {
  const loaded = getMap(root, true);
  if (!loaded.map) {
    replaceStale(root, new Set(), true);
    return;
  }
  const mapTime = loaded.mtimeMs ?? 0;
  const mapFiles = sourceFilesOf(root, loaded);
  const baseline = loaded.hashes ? await loaded.hashes.catch(() => null) : null;
  const changed = new Set();
  // staleGlobs 命中、但没能归属到具体接口的文件
  const extra = new Set();
  for (const file of mapFiles) {
    try {
      const stat = await fs.promises.stat(file);
      if (stat.mtimeMs <= mapTime) continue;
      // mtime 变新但内容和地图生成时一致：只是保存/被 touch，不算过期
      if (
        baseline?.get(file) === sha1(await fs.promises.readFile(file, "utf8"))
      )
        continue;
      changed.add(file);
    } catch {
      // 地图里还有、磁盘上已没有：路由文件被删了
      changed.add(file);
    }
  }
  // 额外监听的文件（默认空）：地图没有覆盖、但会影响它的源码
  for (const glob of config().staleGlobs) {
    let files;
    try {
      files = await vscode.workspace.findFiles(
        new vscode.RelativePattern(folder, glob),
        "**/node_modules/**",
        5000,
      );
    } catch {
      continue;
    }
    for (const uri of files) {
      try {
        const stat = await fs.promises.stat(uri.fsPath);
        if (stat.mtimeMs <= mapTime) continue;
        if (mapFiles.has(uri.fsPath)) changed.add(uri.fsPath);
        else extra.add(uri.fsPath);
      } catch {
        // findFiles 之后被删掉了，下一次 watcher 事件会处理
      }
    }
  }
  replaceStale(root, changed, false, extra);
}

/** 只监听 staleGlobs 里的额外文件；地图里的控制器靠保存/删除事件判断。 */
function watchSources(folder, root) {
  if (sourceWatchers.has(root)) return;
  const list = [];
  for (const glob of config().staleGlobs) {
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folder, glob),
    );
    const mark = (uri) => {
      if (uri?.scheme !== "file") return addStaleGeneral(root);
      const loaded = getMap(root, true);
      if (!loaded.map) return addStaleGeneral(root);
      if (!sourceFilesOf(root, loaded).has(uri.fsPath))
        return addStaleExtra(root, uri.fsPath);
      touchSource(root, uri.fsPath);
    };
    watcher.onDidChange(mark);
    watcher.onDidCreate(mark);
    watcher.onDidDelete(mark);
    list.push(watcher);
    extensionContext?.subscriptions.push(watcher);
  }
  sourceWatchers.set(root, list);
  void checkStaleSources(root, folder);
}

/**
 * 地图里的文件被保存或外部改动：内容和地图生成时一致就不算过期。
 * `text` 是刚保存的内容；没有时（删除、外部写入）读盘比对。
 */
function touchSource(root, file, text) {
  const loaded = getMap(root, true);
  if (!loaded.map) return false;
  if (!sourceFilesOf(root, loaded).has(file)) return false;
  const settle = (hashes) => {
    // 等基线期间地图重新生成过：交给新的检查，别用旧基线下结论
    const current = getMap(root, true);
    if (current.abs !== loaded.abs || current.mtimeMs !== loaded.mtimeMs)
      return;
    if (text !== undefined) {
      if (hashes?.get(file) === sha1(text)) removeStaleFile(root, file);
      else addStaleFile(root, file);
      return;
    }
    void fs.promises
      .readFile(file, "utf8")
      .then((content) => {
        if (hashes?.get(file) === sha1(content)) removeStaleFile(root, file);
        else addStaleFile(root, file);
      })
      .catch(() => addStaleFile(root, file));
  };
  if (loaded.hashes)
    void loaded.hashes.then(settle).catch(() => addStaleFile(root, file));
  else addStaleFile(root, file);
  return true;
}

/** 保存、删除、重命名时，看这个文件是不是地图里列出的后端文件；命中返回 true。 */
function markSourceTouched(uri, text) {
  if (!uri || uri.scheme !== "file") return false;
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const root = folder.uri.fsPath;
    const loaded = getMap(root, true);
    if (!loaded.map) continue;
    if (sourceFilesOf(root, loaded).has(uri.fsPath))
      return touchSource(root, uri.fsPath, text);
  }
  return false;
}

function setupStaleTracking() {
  disposeSourceWatchers();
  staleFiles.clear();
  staleExtraFiles.clear();
  staleGeneral.clear();
  sourceFiles.clear();
  refreshStatus();
  for (const folder of vscode.workspace.workspaceFolders ?? [])
    watchSources(folder, folder.uri.fsPath);
}

function terminalCwd(terminal) {
  const cwd = terminal.creationOptions?.cwd;
  if (!cwd) return undefined;
  return typeof cwd === "string" ? cwd : cwd.fsPath;
}

/**
 * 复用同一个“API Jump”终端：先看本次会话创建的；再按名字与工作目录找回
 * 窗口重载后由 VS Code 恢复的终端（此时扩展内存里的表是空的）。
 */
function reuseTerminal(root) {
  const known = terminals.get(root);
  if (known && known.exitStatus === undefined) return known;
  terminals.delete(root);
  const candidates = vscode.window.terminals.filter(
    (terminal) =>
      terminal.exitStatus === undefined && terminal.name === TERMINAL_NAME,
  );
  const sameRoot = candidates.find((terminal) => {
    const cwd = terminalCwd(terminal);
    return cwd !== undefined && path.resolve(cwd) === path.resolve(root);
  });
  // 单根工作区且只有一个同名终端时，cwd 拿不到也认它
  const picked =
    sameRoot ??
    ((vscode.workspace.workspaceFolders?.length ?? 0) === 1 &&
    candidates.length === 1
      ? candidates[0]
      : undefined);
  if (picked) terminals.set(root, picked);
  return picked;
}

/** 只在用户点击时执行；命令来自设置，终端可见、可中断。 */
function generateMap() {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (!folders.length) {
    vscode.window.showInformationMessage("API Jump: 没有打开工作区");
    return;
  }
  const command = config().generateCommand;
  if (!command) {
    vscode.window.showWarningMessage(
      'API Jump: 先在设置里配置 apiJump.generateCommand，例如 "npm run api-map"。',
    );
    return;
  }
  const stale = folders.filter((folder) => isStaleRoot(folder.uri.fsPath));
  const targets = stale.length ? stale : folders;
  for (const folder of targets) {
    const root = folder.uri.fsPath;
    let terminal = reuseTerminal(root);
    if (!terminal) {
      terminal = vscode.window.createTerminal({
        name: TERMINAL_NAME,
        cwd: folder.uri,
      });
      terminals.set(root, terminal);
    }
    terminal.show();
    terminal.sendText(command);
  }
}

/** 同一次匹配里可能有多个控制器/多个候选端点，按位置去重。 */
function dedupeTargets(targets) {
  const seen = new Set();
  const out = [];
  for (const target of targets) {
    const key = `${target.endpoint.method} ${target.endpoint.path} ${target.endpoint.file} ${target.endpoint.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(target);
  }
  return out;
}

/** 解析文档里的调用并匹配接口；结果按 uri + version 缓存，悬停高频触发时不重复扫描。 */
function analyze(document) {
  const info = fileInfo(document);
  if (!info) return [];
  const settings = config();
  if (!included(info.rel, settings)) return [];
  const cacheKey = document.uri.toString();
  const cached = hitCache.get(cacheKey);
  if (cached && cached.version === document.version) return cached.hits;
  const hits = [];
  const loaded = getMap(info.root);
  if (loaded.map) {
    const text = document.getText();
    const constants = { ...settings.constants, ...lib.collectConstants(text) };
    const prefix =
      settings.apiPrefix ||
      (loaded.map.globalPrefix ? `/${loaded.map.globalPrefix}` : "");
    for (const hit of lib.extractCalls(text, {
      calls: settings.calls,
      factories: settings.factories,
    })) {
      const targets = [];
      if (hit.kind === "factory") {
        const base = lib.evaluatePath(hit, { constants, apiPrefix: prefix });
        if (!base) continue;
        for (const candidate of lib.factoryCandidates(base, hit.factoryKind)) {
          for (const endpoint of lib.matchEndpoints(
            candidate.path,
            candidate.method,
            loaded.index,
          ))
            targets.push({
              method: candidate.method,
              path: candidate.path,
              endpoint,
            });
        }
      } else {
        const requestPath = lib.evaluatePath(hit, {
          constants,
          apiPrefix: prefix,
        });
        if (!requestPath) continue;
        for (const endpoint of lib.matchEndpoints(
          requestPath,
          hit.method,
          loaded.index,
        ))
          targets.push({
            method: hit.method === "ANY" ? endpoint.method : hit.method,
            path: requestPath,
            endpoint,
          });
      }
      if (targets.length)
        hits.push({ ...hit, targets: dedupeTargets(targets) });
    }
  }
  hitCache.set(cacheKey, { version: document.version, hits });
  return hits;
}

function hitAt(document, position) {
  for (const hit of analyze(document)) {
    const range = new vscode.Range(
      document.positionAt(hit.start),
      document.positionAt(hit.end),
    );
    if (range.contains(position)) return hit;
  }
  return null;
}

function provideHover(document, position) {
  const hit = hitAt(document, position);
  if (!hit) return;
  const settings = config();
  const md = new vscode.MarkdownString();
  const info = fileInfo(document);
  if (info) {
    const state = staleState(info.root);
    const changed = new Set();
    for (const target of hit.targets) {
      const file = target.endpoint.file;
      const abs = path.isAbsolute(file) ? file : path.join(info.root, file);
      if (state.files.has(abs)) changed.add(file);
    }
    const names = [...changed].map((file) => path.basename(file));
    const shownNames = `${names.slice(0, 3).join("、")}${names.length > 3 ? " 等" : ""}`;
    const reason = names.length
      ? `**接口对应的控制器已修改**：${shownNames} 比地图新，悬停信息可能过期`
      : state.general
        ? "**路由地图可能已过期**：后端接口相关文件已修改"
        : "";
    if (reason) {
      const hint = settings.generateCommand
        ? `点击状态栏的 API Jump，或运行 \`${settings.generateCommand.replaceAll("`", "\\`")}\` 重新生成`
        : "点击状态栏的 API Jump 重新生成";
      md.appendMarkdown(`⚠ ${reason}。${hint}。\n\n`);
    }
  }
  md.appendMarkdown(`**${hit.name}**\n\n`);
  const shown = hit.targets.slice(0, settings.maxResults);
  for (const target of shown) {
    md.appendMarkdown(
      lib.formatEndpoint(target.endpoint, settings.markerDescriptions),
    );
    md.appendMarkdown("\n\n");
  }
  if (hit.targets.length > shown.length)
    md.appendMarkdown(
      `_还有 ${hit.targets.length - shown.length} 个匹配，未全部显示_`,
    );
  return new vscode.Hover(md);
}

function provideDefinition(document, position) {
  const hit = hitAt(document, position);
  if (!hit) return;
  const info = fileInfo(document);
  if (!info) return;
  const seen = new Set();
  const locations = [];
  for (const { endpoint } of hit.targets) {
    const abs = path.isAbsolute(endpoint.file)
      ? endpoint.file
      : path.join(info.root, endpoint.file);
    const key = `${abs}:${endpoint.line}`;
    if (seen.has(key) || !fs.existsSync(abs)) continue;
    seen.add(key);
    locations.push(
      new vscode.Location(
        vscode.Uri.file(abs),
        new vscode.Position(endpoint.line - 1, 0),
      ),
    );
  }
  return locations.length ? locations : undefined;
}

/** 只清缓存并重新读当前地图；不会执行任何项目脚本。 */
function refresh() {
  clearCaches();
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (!folders.length) {
    output.appendLine("API Jump: 没有打开工作区");
    return;
  }
  for (const folder of folders) {
    const loaded = getMap(folder.uri.fsPath, true);
    output.appendLine(
      loaded.map
        ? `API Jump: ${folder.name} — ${loaded.map.endpoints.length} 个接口`
        : `API Jump: ${folder.name} — ${loaded.error}`,
    );
  }
}

function activate(context) {
  extensionContext = context;
  output = vscode.window.createOutputChannel(OUTPUT_NAME);
  statusBar = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100,
  );
  statusBar.command = "apiJump.generateMap";
  statusBar.text = "$(warning) API Jump: 地图过期";
  statusBar.backgroundColor = new vscode.ThemeColor(
    "statusBarItem.warningBackground",
  );
  statusBar.hide();
  context.subscriptions.push(
    output,
    statusBar,
    vscode.languages.registerHoverProvider(SELECTOR, { provideHover }),
    vscode.languages.registerDefinitionProvider(SELECTOR, {
      provideDefinition,
    }),
    vscode.commands.registerCommand("apiJump.refresh", refresh),
    vscode.commands.registerCommand("apiJump.generateMap", generateMap),
    vscode.workspace.onDidSaveTextDocument((document) =>
      markSourceTouched(document.uri, document.getText()),
    ),
    vscode.workspace.onDidDeleteFiles((event) => {
      for (const uri of event.files) markSourceTouched(uri);
    }),
    vscode.workspace.onDidRenameFiles((event) => {
      for (const file of event.files) {
        markSourceTouched(file.oldUri);
        markSourceTouched(file.newUri);
      }
    }),
    vscode.window.onDidCloseTerminal((terminal) => {
      for (const [root, current] of terminals)
        if (current === terminal) terminals.delete(root);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("apiJump")) return;
      clearCaches();
      disposeWatchers();
      setupStaleTracking();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      clearCaches();
      disposeWatchers();
      setupStaleTracking();
    }),
  );
  setupStaleTracking();
}

function deactivate() {
  disposeWatchers();
  disposeSourceWatchers();
}

module.exports = { activate, deactivate };
