# Package Scripts

**English** | [简体中文](README.zh-CN.md)

An Orca plugin that recursively scans the workspace for `package.json` files, groups their `scripts` by package, and runs a script in a terminal with one click. The entry point is **Package Scripts** in the status bar; clicking it opens the package-scripts view (an Orca custom editor). It creates no files in your project and needs no carrier file such as `.orca/package-scripts.package-scripts`.

![Package Scripts cover](assets/cover.png)

## Installation

Install from the Orca plugin directory once the plugin is listed there:

```sh
orca plugin install lincq-cn.package-scripts
```

The community directory indexes the newest `vX.Y.Z` tag of [lincq-cn/orca-package-scripts](https://github.com/lincq-cn/orca-package-scripts), usually within about an hour. Until it appears, install the tag directly:

```sh
orca plugin install lincq-cn/orca-package-scripts@v1.1.16
```

Either way Orca asks you to approve trusted-worker permissions; rerun with the suggested `--approve <fingerprint>` flag. A Git install derives the publisher from the repository owner, so the installed identity is `lincq-cn.package-scripts`.

To install a local checkout instead, commit first (`orca plugin install` uses `HEAD`) and install the folder:

```sh
git add -A && git commit -m "release: v1.1.16"
orca plugin install .
```

A local-directory install uses the publisher `local`, so the installed identity is `local.package-scripts`. Move `node_modules/` and `.orca/` out of the folder first (or install from a clean clone): symlinks such as `node_modules/.bin/tsc` are rejected by Orca (`symlink not allowed in plugin content`). For development use `orca plugin dev watch .`.

### Releasing

Bump `version` in `orca-plugin.json` and `package.json`, commit, then push an annotated tag:

```sh
git tag vX.Y.Z && git push origin vX.Y.Z
```

Run `orca plugin validate .` and `orca plugin release-entry . --json` before pushing the tag. The directory indexes the newest version tag automatically; there is no submission form.

## Usage

Four steps from opening `package.json` to running a script.

### 1. Open `package.json`

Open any `package.json` in the workspace in Orca. When the workspace contains npm scripts, the status bar shows an **N scripts** entry:

![Click the script count in the status bar to open the view](assets/usage-statusbar.en.png)

Click it to open the Package Scripts view. You can also run **Open Package Scripts** from the command palette, or right-click the `package.json` tab → **Open With** → **Package Scripts**.

### 2. Switch to the view

When `package.json` is already open in the source editor, click the pen icon in the tab toolbar to switch to the Package Scripts view; `<>` is the source editor and the branch icon is Changes:

![package.json tab toolbar](assets/usage-switch.en.png)

### 3. Find a script and run it

The view lists every script grouped by package. The search box matches script names, commands, package names, and package directories; click the play button on the right of a script to run it in a new terminal:

![The view and the run button](assets/usage-view.en.png)

- ① Search: script name / command / package name / directory
- ② Grouped by package: click a package row to expand or collapse
- ③ Click the play button to run a script
- ④ Script count and refresh in the top-right corner
- ⑤ The npm / pnpm badge at the end of each row is the detected package manager

### 4. Check the result in the terminal

The play button opens a new terminal tab and switches to it; the cwd is the directory of the package that owns the script (the workspace root for the root package):

![The result in the terminal](assets/usage-run.en.png)

The command is always `cd '<package dir>' && <pm> run '<script>'`.

## Entry points and views

- The plugin worker scans the currently focused workspace on startup; the **N scripts** status-bar item appears only when npm scripts exist. When the scan reaches the 300-package / 2,000-script cap, it shows **N+ scripts**, meaning some scripts were not counted.
- Clicking the status-bar item, or running **Open Package Scripts** from the command palette, opens the first `package.json` with scripts in the current workspace, using the Orca CLI and this plugin's custom editor (the root package wins when present; a monorepo without a root package still opens a subpackage).
- You can also pick **Package Scripts** from the editor's **Open With**. Because `package.json` still opens in Orca's source editor by default, the custom editor uses `priority: "option"`.
- On first load the view locates the package matching the currently open `package.json` and expands only that package; other packages stay collapsed. It re-locates after a branch switch.
- Projects without scripts show no status-bar item; so do cases with no open workspace or a remote workspace. When switching workspace or branch, it hides the old count first and then scans the new directory, so a slow scan never briefly shows the previous workspace's script count.
- Orca's "Global" workspace is the user's home directory; recursively counting it would add up the scripts of every project under home (often thousands), so the status bar shows no count for it and the view tells you to open a specific project instead of scanning the whole home directory.

## Features

- Recursively scans `package.json` files in the workspace, automatically skipping `node_modules`, `.vscode-test`, `.git`, and directories starting with `.`.
- Groups scripts by package; the search box matches script names, commands, package names, and package directories across packages.
- The play button on the right of each script runs it in a new terminal and switches to that terminal tab; the terminal cwd is the directory of the package that owns the script, or the workspace root for the root package.
- Scan caps: 300 packages / 2,000 scripts / 10 seconds; when a cap is hit, it returns the partial result and marks it "truncated".
- A `package.json` that fails to read is recorded as a warning and does not affect other packages.
- The view renders at most 400 script rows at a time; it shows at most 20 warnings and returns at most 200 search results; command text longer than 300 characters is truncated.
- The last successful scan is cached by the worker per "workspace branch + four settings": reopening the view does not rescan, and the status bar and view share the same result. Manual refresh, switching branch/workspace, or changing this plugin's settings forces a rescan.
- Before the full scan, it spends at most 1 second checking whether the directory tree contains any `package.json`; if none, it returns an empty result without walking the whole tree. Empty results are not cached: after adding a `package.json`, reopen the view or click refresh to see it. The 1-second probe keeps repeated checks cheap.
- Orca's "Global" workspace (the user's home directory) is not scanned; the status bar and the view both tell you to open a specific project, avoiding a scan of every project under home.

Cases that are not scanned:

- No open workspace, or the workspace is on SSH / a remote runtime;
- The current workspace is Orca's "Global" workspace (the user's home directory);
- `autoDetect` is off;
- The directory tree contains no `package.json` (probed for at most 1 second, stops on a hit);
- The last non-empty scan cache matches (empty results are not cached);
- A directory is named `node_modules`, `.vscode-test`, `.git`, or is a hidden directory starting with `.`; symlinked directories are not followed;
- A package directory matched by `exclude` is not read, but its subdirectories are still checked with glob semantics.

The run command is always:

```sh
cd '<package dir>' && <pm> run '<script>'
```

Script names starting with `-` are written as `<pm> run -- '<script>'` so npm/yarn do not treat them as options. Directories and script names are escaped with POSIX single-quote rules.

## Settings

- `autoDetect` (default `true`): when off, no `package.json` is scanned and the status-bar item is hidden; useful for very large directories or when you only want to open the view manually. Re-enabling it or changing other scan settings clears the cache and rescans.
- `packageManager` (default `auto`): in `auto`, it reads the package's own `packageManager` field first, then the root `package.json`'s `packageManager`, then probes lockfiles from the package directory up to the workspace root in npm → pnpm → yarn → bun order; it falls back to `npm` if none is found. You can also pin it to `npm` / `pnpm` / `yarn` / `bun`.
- `exclude`: one glob per line, matching **the path of the directory containing `package.json`, relative to the workspace root** (POSIX separators; the root package is the empty string). Writing only `packages/legacy` excludes only `packages/legacy/package.json` itself, while its subdirectories are still scanned; `packages/legacy/**` excludes descendants too. `**` crosses `/`; `*` and `?` do not. `node_modules`, `.vscode-test`, and `.git` are always excluded.
- `excludeScripts`: one regex per line, matching **the script's command value, not its name**; matching scripts are hidden. For example, `^vitest` hides every script whose command starts with `vitest`; `--watch` hides any script whose command contains that flag. Invalid regexes appear as warnings in the view.

![Package Scripts editor view](assets/screenshot.png)

## Development

```sh
pnpm install
orca plugin types .      # generate Orca typings under .orca/types/
pnpm typecheck           # orca plugin types . + tsc --noEmit
orca plugin test .       # run src/*.test.ts
orca plugin check .      # validate the manifest and custom editor entry
orca plugin dev watch .  # load the current directory into Orca, print logs and reloads, Ctrl-C to unload
orca plugin shot . --editor ./test/fixtures/basic/package.json
```

`orca plugin test .` covers scanning (`src/scan.test.ts`) and the worker's run flow (`src/run.test.ts`). `orca plugin check .` checks the `editor/main.ts` entry and the manifest contribution points.

On first load Orca asks for approval (the plugin runs as a trusted worker with your user permissions), so the first `plugin.request` may return `approval_required`; approve it manually in Orca. The status-bar entry cannot be used before approval.

## Limitations

- In Orca 1.4.291, `customEditors`, `commands`, and `statusBarItems` are static contributions and cannot be registered or removed dynamically based on workspace contents. The status-bar item hides when there are no npm scripts, but **Package Scripts** still appears in the `package.json` Open With menu and the command palette; this is a hard limitation of Orca's current manifest capabilities, not something the plugin can work around. The only way to have zero entry points is to disable the plugin, which also prevents opening the view when scripts exist.
- Local workspaces only; SSH / runtime workspaces show no status-bar item and the view shows "local workspaces only".
- No file watching: after editing `package.json`, click refresh in the top-right of the view; switching workspace/branch or changing this plugin's settings also rescans.
- The view is read-only and does not edit `package.json`; do not edit files in this view. The source editor remains the default way to open `package.json`.
- There is no `install` pseudo-task; it only lists and runs scripts that actually exist in `package.json`.
- There is no "jump to package.json" action; use Open With to pick the source editor or open the file directly.
- There is no stop action for scripts; stop them in the terminal.
- The run command uses POSIX shell quoting and supports macOS / Linux only.

## References

- https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md
