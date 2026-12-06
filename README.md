# Package Scripts

Orca 右侧栏插件：递归扫描工作区里的 `package.json`，按包分组列出 `scripts`，点一下即可在终端里运行。面板入口是 `src/panel.tsx`，插件自己的 worker 是 `src/worker.ts`，`src/protocol.ts` 定义两端的请求与结果类型。Orca 加载时直接转译这两个文件，没有构建步骤：保存即重载（worker 重载会丢内存状态）。

![Package Scripts 封面](assets/cover.png)

## 安装

从本地目录安装正式版本（不是 `dev load` 的开发插件）：

```sh
git add -A && git commit -m "release: v1.0.0"
orca plugin install .
```

`orca plugin install` 按已提交的 `HEAD` 安装，未提交改动不会进入安装包；本地目录安装的 publisher 是 `local`，安装身份为 `local.package-scripts`。首次安装会要求批准 trusted-worker 权限，按提示执行带 `--approve <fingerprint>` 的命令即可。开发时仍可用 `orca plugin dev watch .`。

安装前先把 `node_modules/` 和 `.orca/` 移出插件目录（或从干净 clone 安装）：本地目录安装会扫描整个文件夹，`node_modules/.bin/tsc` 这类符号链接会被 Orca 拒绝（`symlink not allowed in plugin content`）。

发布到 catalog 时用 `orca plugin release-entry . --json` 生成 release 条目；`repository` 指向 `https://github.com/lincq-cn/orca-package-scripts`，从该 Git 仓库安装时 publisher 会按仓库 owner 派生为 `lincq-cn`。

## 功能

- 递归扫描工作区里的 `package.json`，自动跳过 `node_modules`、`.vscode-test`、`.git` 和以 `.` 开头的目录。
- 按包分组显示脚本；搜索框可跨包匹配脚本名、命令、包名与包目录。
- 每个脚本右侧的播放按钮会在新终端中运行它；终端 cwd 是脚本所属包的目录，根包则是工作区根目录。
- 扫描上限为 300 个包 / 2000 个脚本 / 10 秒；达到上限时返回已收集的部分结果并标记“已截断”。
- 读取失败的 `package.json` 记入警告，不影响其余包。
- 最近一次成功扫描按工作区分支缓存：关闭再打开面板会先把缓存同步上屏，再异步确认设置是否变化；缓存命中不启动 worker、不重复扫描。手动刷新、切换分支或修改本插件设置时强制重扫。
- 工作区没有 npm scripts 时不渲染任何插件内容；如果有读取警告，则保留正常视图显示警告。
- 为了不触发 Orca 的节点上限，面板一次最多渲染 400 个脚本行；警告最多显示 20 条，搜索最多返回 200 条。

运行命令固定为：

```sh
cd '<包目录>' && <pm> run '<脚本>'
```

以 `-` 开头的脚本名会写成 `<pm> run -- '<脚本>'`，避免被 npm/yarn 当成选项。目录和脚本名按 POSIX 单引号规则转义。

## 设置

- `packageManager`（默认 `auto`）：`auto` 时依次取包自己的 `packageManager` 字段、根 `package.json` 的 `packageManager` 字段，再从包目录向上到工作区根按 npm → pnpm → yarn → bun 的顺序探测 lockfile；都没有则回退 `npm`。也可以直接固定为 `npm` / `pnpm` / `yarn` / `bun`。
- `exclude`：每行一个 glob，匹配 **`package.json` 所在目录相对工作区根的路径**（POSIX 分隔符，根包为空字符串）。只写 `packages/legacy` 时仅排除 `packages/legacy/package.json` 本身，它下面的子目录仍会被扫描；写 `packages/legacy/**` 才会连同后代一起排除。`**` 可跨 `/`，`*` 与 `?` 不跨 `/`。`node_modules`、`.vscode-test`、`.git` 始终排除。
- `excludeScripts`：每行一个正则，匹配 **脚本的命令值，不是脚本名**，命中的脚本不显示。例如 `^vitest` 隐藏所有命令以 `vitest` 开头的脚本；`--watch` 隐藏命令里含该参数的任何脚本。无效正则会出现在面板的警告里。

![Package Scripts 面板](assets/screenshot.png)

## 开发

```sh
pnpm install
orca plugin types .     # 生成 .orca/types/ 下的 Orca 类型
pnpm typecheck          # orca plugin types . + tsc --noEmit
orca plugin test .      # 跑 src/*.test.ts(x)
orca plugin check .     # 用 src/panel.check.ts 的 empty / loaded / remote 场景渲染面板
orca plugin dev watch . # 把当前目录加载进 Orca，打印日志与重载信息，Ctrl-C 卸载
```

`orca plugin test .` 覆盖扫描（`src/scan.test.ts`）、worker 的 run 流程（`src/run.test.ts`）与面板（`src/panel.test.tsx`）；`orca plugin check .` 用 `test/fixtures/basic` 渲染 loaded 场景，用 `test/fixtures/empty` 渲染无脚本场景。

首次加载时 Orca 会要求批准（插件以 trusted-worker 方式用你的用户权限运行），第一次 `plugin.request` 可能返回 `approval_required`；请在 Orca 中手动批准，批准前无法使用面板。

## 限制

- 仅支持本地工作区；SSH / runtime 工作区会显示“仅支持本地工作区”。
- Orca 的面板贡献是静态的，不能按工作区动态移除右侧栏 tab；没有 npm scripts 时插件不渲染任何内容，但 tab 本身仍由 Orca 显示。
- 没有自动文件监听：修改 `package.json` 后需要手动点刷新；没有脚本时面板不缓存空结果，重新打开面板也会重扫；切换工作区/分支或修改本插件设置时同样会重新扫描。
- 没有 `install` 伪任务，只列出并运行 `package.json` 里真实存在的 scripts。
- 没有“跳转到 package.json”的动作。
- 没有停止脚本的动作，需要在终端里自行停止。
- 运行命令使用 POSIX shell 引号规则，仅支持 macOS / Linux。

## 参考

- https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md
