# Package Scripts

[English](README.md) | **简体中文**

Orca 插件：递归扫描工作区里的 `package.json`，按包分组列出 `scripts`，点一下即可在终端里运行。入口是状态栏的 **Package Scripts**；点击后打开包脚本视图（Orca 自定义编辑器），不会在项目里创建任何文件，也不需要 `.orca/package-scripts.package-scripts` 之类的载体。

![Package Scripts 封面](assets/cover.png)

## 安装

插件被 Orca 插件目录收录后，可以直接按 id 安装：

```sh
orca plugin install lincq-cn.package-scripts
```

社区目录会自动索引 [lincq-cn/orca-package-scripts](https://github.com/lincq-cn/orca-package-scripts) 最新的 `vX.Y.Z` tag，通常一小时内出现。收录前可以先按 tag 安装：

```sh
orca plugin install lincq-cn/orca-package-scripts@v1.1.16
```

两种方式都会要求批准 trusted-worker 权限，按提示执行带 `--approve <fingerprint>` 的命令即可。Git 安装的 publisher 按仓库 owner 派生，安装身份为 `lincq-cn.package-scripts`。

如果要从本地目录安装，先提交（`orca plugin install` 按 `HEAD` 安装）再安装该目录：

```sh
git add -A && git commit -m "release: v1.1.16"
orca plugin install .
```

本地目录安装的 publisher 是 `local`，安装身份为 `local.package-scripts`。安装前先把 `node_modules/` 和 `.orca/` 移出插件目录（或从干净 clone 安装）：`node_modules/.bin/tsc` 这类符号链接会被 Orca 拒绝（`symlink not allowed in plugin content`）。开发时仍可用 `orca plugin dev watch .`。

### 发布

修改 `orca-plugin.json` 与 `package.json` 的 `version`，提交后推送 annotated tag：

```sh
git tag vX.Y.Z && git push origin vX.Y.Z
```

推送前先跑 `orca plugin validate .` 和 `orca plugin release-entry . --json` 检查。目录会自动索引最新的版本 tag，不需要提交表单。

## 使用

从打开 `package.json` 到脚本跑起来，一共四步。

### 1. 打开 `package.json`

在 Orca 里打开工作区中的任意 `package.json`。工作区里存在 npm scripts 时，状态栏会出现「N 个脚本」入口：

![点击状态栏的脚本计数打开视图](assets/usage-statusbar.png)

点击它即可打开 Package Scripts 视图；也可以从命令面板执行「打开 Package Scripts」，或在 `package.json` 标签页上右键 → **Open With** → **Package Scripts**。

### 2. 切换到视图

`package.json` 已经由源码编辑器打开时，点标签页工具栏里的笔尖图标切到 Package Scripts 视图；`<>` 是源码、分支图标是更改：

![package.json 标签页工具栏](assets/usage-switch.png)

### 3. 找到脚本并运行

视图按包分组列出所有脚本。搜索框可以按脚本名、命令、包名或包目录过滤；点脚本右侧的播放按钮，就会在新终端里运行它：

![视图与运行按钮](assets/usage-view.png)

- ① 搜索：脚本名 / 命令 / 包名 / 目录
- ② 按包分组：点包名行展开 / 折叠
- ③ 点播放按钮运行脚本
- ④ 右上角是脚本计数与刷新
- ⑤ 每行末尾的 npm / pnpm 标记是探测到的包管理器

### 4. 在终端里查看结果

播放按钮会新开一个终端 tab 并自动切过去，cwd 是脚本所属包的目录（根包则是工作区根目录）：

![终端里的运行结果](assets/usage-run.png)

实际执行的命令固定为 `cd '<包目录>' && <pm> run '<脚本>'`。

## 入口与视图

- 插件 worker 在启动时扫描当前聚焦的工作区；只有存在 npm scripts 时才显示状态栏项 **N 个脚本**。扫描达到 300 包 / 2000 脚本上限时显示 **N+ 个脚本**，表示还有未计入的部分。
- 点击状态栏项，或从命令面板执行 **打开 Package Scripts**，会通过 Orca CLI 用本插件的自定义编辑器打开当前工作区中第一个含脚本的 `package.json`（有根包时优先根包；monorepo 没有根包也能打开子包）。
- 也可以在编辑器的 **Open With** 里选择 **Package Scripts**；因为 `package.json` 默认仍由 Orca 源码编辑器打开，所以这里使用 `priority: "option"`。
- 视图首次加载时按当前打开的 `package.json` 内容定位对应包，只展开这个包，其他包保持折叠；分支切换后会重新定位。
- 没有脚本的项目不显示状态栏项；没有打开的工作区或远程工作区也不会显示。切换工作区或分支时先隐藏旧计数，再扫描新目录，避免慢扫描期间短暂显示上一个工作区的脚本数。
- Orca 的「全局」工作区是用户主目录，递归统计会把主目录下所有项目的脚本加在一起（常见上千个），因此状态栏不为它显示脚本数，视图也会直接提示打开具体项目而不是扫描整个 home。

## 功能

- 递归扫描工作区里的 `package.json`，自动跳过 `node_modules`、`.vscode-test`、`.git` 和以 `.` 开头的目录。
- 按包分组显示脚本；搜索框可跨包匹配脚本名、命令、包名与包目录。
- 每个脚本右侧的播放按钮会在新终端中运行它，并自动切到该终端 tab；终端 cwd 是脚本所属包的目录，根包则是工作区根目录。
- 扫描上限为 300 个包 / 2000 个脚本 / 10 秒；达到上限时返回已收集的部分结果并标记“已截断”。
- 读取失败的 `package.json` 记入警告，不影响其余包。
- 视图一次最多渲染 400 个脚本行；警告最多显示 20 条，搜索最多返回 200 条；命令文本超过 300 字符会截断。
- 最近一次成功扫描由 worker 按“工作区分支 + 四项设置”缓存：重新打开视图不会重新扫描，状态栏与视图共用同一份结果；手动刷新、切换分支/工作区或修改本插件设置时强制重扫。
- 完整扫描前先用最多 1 秒确认目录树里有没有 `package.json`；完全没有就直接返回空结果，不再遍历整棵树。空结果不缓存：新增 `package.json` 后重新打开视图或点刷新即可看到，1 秒探测让重复检查保持低开销。
- Orca 的「全局」工作区（用户主目录）不扫描，状态栏与视图都会直接提示打开具体项目，避免把整个 home 下所有项目加起来扫描。

不会扫描的情况汇总：

- 没有打开工作区，或工作区在 SSH / 远程 runtime 上；
- 当前是 Orca 的「全局」工作区（用户主目录）；
- `autoDetect` 关闭；
- 目录树里没有 `package.json`（最多探测 1 秒，命中即停止）；
- 命中最近一次非空扫描缓存（空结果不缓存）；
- 目录名是 `node_modules`、`.vscode-test`、`.git` 或以 `.` 开头的隐藏目录；符号链接目录不跟随；
- `exclude` 命中的包目录不读取，但其子目录仍按 glob 语义继续检查。

运行命令固定为：

```sh
cd '<包目录>' && <pm> run '<脚本>'
```

以 `-` 开头的脚本名会写成 `<pm> run -- '<脚本>'`，避免被 npm/yarn 当成选项。目录和脚本名按 POSIX 单引号规则转义。

## 设置

- `autoDetect`（默认 `true`）：关闭后不扫描任何 `package.json`，状态栏隐藏；适合超大目录或只想手动打开视图的场景。重新开启或修改其他扫描设置会清空缓存并重扫。
- `packageManager`（默认 `auto`）：`auto` 时依次取包自己的 `packageManager` 字段、根 `package.json` 的 `packageManager` 字段，再从包目录向上到工作区根按 npm → pnpm → yarn → bun 的顺序探测 lockfile；都没有则回退 `npm`。也可以直接固定为 `npm` / `pnpm` / `yarn` / `bun`。
- `exclude`：每行一个 glob，匹配 **`package.json` 所在目录相对工作区根的路径**（POSIX 分隔符，根包为空字符串）。只写 `packages/legacy` 时仅排除 `packages/legacy/package.json` 本身，它下面的子目录仍会被扫描；写 `packages/legacy/**` 才会连同后代一起排除。`**` 可跨 `/`，`*` 与 `?` 不跨 `/`。`node_modules`、`.vscode-test`、`.git` 始终排除。
- `excludeScripts`：每行一个正则，匹配 **脚本的命令值，不是脚本名**，命中的脚本不显示。例如 `^vitest` 隐藏所有命令以 `vitest` 开头的脚本；`--watch` 隐藏命令里含该参数的任何脚本。无效正则会出现在视图的警告里。

![Package Scripts 编辑器视图](assets/screenshot.png)

## 开发

```sh
pnpm install
orca plugin types .      # 生成 .orca/types/ 下的 Orca 类型
pnpm typecheck           # orca plugin types . + tsc --noEmit
orca plugin test .       # 跑 src/*.test.ts
orca plugin check .      # 校验 manifest 与自定义编辑器入口
orca plugin dev watch .  # 把当前目录加载进 Orca，打印日志与重载信息，Ctrl-C 卸载
orca plugin shot . --editor ./test/fixtures/basic/package.json
```

`orca plugin test .` 覆盖扫描（`src/scan.test.ts`）与 worker 的 run 流程（`src/run.test.ts`）。`orca plugin check .` 会检查 `editor/main.ts` 入口与 manifest 贡献点。

首次加载时 Orca 会要求批准（插件以 trusted-worker 方式用你的用户权限运行），第一次 `plugin.request` 可能返回 `approval_required`；请在 Orca 中手动批准，批准前无法使用状态栏入口。

## 限制

- Orca 1.4.291 的 `customEditors`、`commands` 与 `statusBarItems` 都是静态贡献，不能按工作区内容动态注册或移除。没有 npm scripts 时状态栏项会隐藏，但 **Package Scripts 仍会出现在 `package.json` 的 Open With 与命令面板**；这是 Orca 当前 manifest 能力的硬限制，不是插件可以绕过的。要做到完全零入口，只能禁用插件，那样也就无法在存在脚本时打开视图。
- 仅支持本地工作区；SSH / runtime 工作区不会显示状态栏项，视图会显示“仅支持本地工作区”。
- 没有自动文件监听：修改 `package.json` 后需要点视图右上角的刷新；切换工作区/分支或修改本插件设置时同样会重新扫描。
- 视图是只读的，不编辑 `package.json`；不要在这个视图里改文件，源码编辑器仍是 `package.json` 的默认打开方式。
- 没有 `install` 伪任务，只列出并运行 `package.json` 里真实存在的 scripts。
- 没有“跳转到 package.json”的动作；需要编辑时用 Open With 选择源码编辑器或直接打开文件。
- 没有停止脚本的动作，需要在终端里自行停止。
- 运行命令使用 POSIX shell 引号规则，仅支持 macOS / Linux。

## 参考

- https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md
