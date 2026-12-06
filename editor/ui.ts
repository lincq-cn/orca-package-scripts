// Vanilla DOM UI for the Package Scripts custom editor.
// The editor is read-only: package.json itself stays in Orca's normal source editor.
import type {
  PackageInfo,
  PackageScript,
  RunResult,
  ScanResult,
  ScanWarning
} from '../src/protocol'

type LoadedScan = Extract<ScanResult, { ok: true }>

const MAX_SCRIPT_ROWS = 400
const MAX_SEARCH_RESULTS = 200
const MAX_WARNINGS = 20
const COMMAND_DISPLAY_LIMIT = 300

const STYLES = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; overflow: hidden; }
  body {
    background: var(--orca-background, #1e1e1e);
    color: var(--orca-foreground, #ddd);
    font: 13px/1.45 var(--orca-font-sans, system-ui, -apple-system, sans-serif);
  }
  .app { display: flex; flex-direction: column; height: 100vh; min-width: 0; overflow: hidden; }
  .header {
    display: flex; flex-direction: column; gap: 8px;
    padding: 14px 16px 10px; border-bottom: 1px solid var(--orca-border, #333);
    flex: 0 0 auto; min-width: 0;
  }
  .title-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .title { font-size: 14px; font-weight: 600; white-space: nowrap; }
  .meta {
    flex: 1 1 auto; min-width: 0; color: var(--orca-muted-foreground, #999);
    font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .badge {
    flex: 0 0 auto; padding: 1px 7px; border-radius: 999px;
    border: 1px solid var(--orca-border, #444); color: var(--orca-muted-foreground, #aaa);
    font-size: 11px; white-space: nowrap;
  }
  .icon-button {
    flex: 0 0 auto; width: 26px; height: 26px; padding: 0; border: 1px solid transparent;
    border-radius: 5px; background: transparent; color: var(--orca-foreground, #ddd);
    cursor: pointer; font-size: 15px; line-height: 1;
  }
  .icon-button:hover { background: var(--orca-muted, #333); border-color: var(--orca-border, #444); }
  .icon-button:disabled { opacity: .45; cursor: default; }
  .search {
    width: 100%; min-width: 0; padding: 6px 9px; border-radius: 5px;
    border: 1px solid var(--orca-border, #444);
    background: var(--orca-input, #252525); color: var(--orca-foreground, #ddd);
    font: inherit; outline: none;
  }
  .search:focus { border-color: var(--orca-accent, #4d9cff); }
  .content {
    flex: 1 1 auto; min-height: 0; min-width: 0;
    overflow-y: auto; overflow-x: hidden; padding: 10px 12px 24px;
  }
  .package { margin: 0 0 8px; min-width: 0; }
  .package > summary {
    display: flex; align-items: baseline; gap: 8px; min-width: 0;
    padding: 6px 6px; border-radius: 5px; cursor: pointer; list-style: none;
  }
  .package > summary::-webkit-details-marker { display: none; }
  .package > summary:hover { background: var(--orca-muted, #2d2d2d); }
  .package > summary .caret { flex: 0 0 auto; width: 10px; color: var(--orca-muted-foreground, #999); }
  .package[open] > summary .caret { transform: rotate(90deg); }
  .package-name { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .package-path {
    flex: 1 1 auto; min-width: 0; color: var(--orca-muted-foreground, #999);
    font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .scripts { display: flex; flex-direction: column; gap: 2px; padding: 2px 0 4px 26px; min-width: 0; }
  .script {
    display: flex; align-items: center; gap: 8px; min-width: 0;
    padding: 4px 6px; border-radius: 5px;
  }
  .script:hover { background: var(--orca-muted, #2d2d2d); }
  .script-text { flex: 1 1 auto; min-width: 0; }
  .script-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .script-command {
    color: var(--orca-muted-foreground, #999); font: 11px/1.5 var(--orca-font-mono, monospace);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .script-error {
    color: var(--orca-destructive, #f06); font-size: 11px;
    white-space: normal; overflow-wrap: anywhere;
  }
  .play {
    flex: 0 0 auto; width: 25px; height: 25px; padding: 0;
    border: 1px solid var(--orca-border, #444); border-radius: 5px;
    background: transparent; color: var(--orca-accent, #4d9cff);
    cursor: pointer; font-size: 12px; line-height: 1;
  }
  .play:hover { background: var(--orca-accent, #4d9cff); color: var(--orca-accent-foreground, #fff); }
  .play:disabled { opacity: .45; cursor: default; }
  .message {
    margin: 4px 0; padding: 10px 12px; border: 1px solid var(--orca-border, #444);
    border-radius: 6px; color: var(--orca-muted-foreground, #aaa);
  }
  .message.error { border-color: var(--orca-destructive, #f06); color: var(--orca-destructive, #f06); }
  .message.warning { color: var(--orca-muted-foreground, #aaa); font-size: 12px; }
  .warning-list { margin: 0; padding-left: 18px; }
  .warning-list li { overflow-wrap: anywhere; }
  .empty { padding: 28px 16px; text-align: center; color: var(--orca-muted-foreground, #999); }
  .empty strong { display: block; margin-bottom: 4px; color: var(--orca-foreground, #ddd); }
  .result { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  .result-path {
    color: var(--orca-muted-foreground, #999); font-size: 11px;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .truncated { color: var(--orca-muted-foreground, #999); font-size: 12px; }
`

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function clip(value: string, limit = COMMAND_DISPLAY_LIMIT): string {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
}

function scriptKey(pkg: PackageInfo, script: PackageScript): string {
  return `${pkg.dir}\0${script.name}`
}

function packageLabel(pkg: PackageInfo): string {
  return pkg.relativeDir === '' ? 'package.json' : pkg.relativeDir
}

function countScripts(packages: PackageInfo[]): number {
  return packages.reduce((sum, pkg) => sum + pkg.scripts.length, 0)
}

function matchesQuery(pkg: PackageInfo, script: PackageScript, query: string): boolean {
  const haystack = `${script.name}\n${script.command}\n${pkg.name}\n${pkg.relativeDir}`.toLowerCase()
  return haystack.includes(query)
}

export function mount(): void {
  // Reading the document also tells Orca this frame is the editor for the open package.json.
  // The view itself is read-only, so no edit is ever applied.
  const documentPromise = orca.document?.get().catch(() => undefined)
  const style = element('style')
  style.textContent = STYLES
  document.head.append(style)

  const app = element('div', 'app')
  const header = element('div', 'header')
  const titleRow = element('div', 'title-row')
  const title = element('span', 'title', 'Package Scripts')
  const meta = element('span', 'meta', '正在扫描 package.json…')
  const badge = element('span', 'badge')
  badge.hidden = true
  const refresh = element('button', 'icon-button', '↻')
  refresh.title = '重新扫描'
  refresh.setAttribute('aria-label', '重新扫描')
  const search = element('input', 'search')
  search.type = 'search'
  search.placeholder = '搜索脚本、命令或包'
  search.setAttribute('aria-label', '搜索脚本')
  titleRow.append(title, meta, badge, refresh)
  header.append(titleRow, search)
  const content = element('div', 'content')
  app.append(header, content)
  document.body.append(app)

  let result: LoadedScan | null = null
  let loading = false
  let error = ''
  let query = ''
  let runningKey = ''
  let runSequence = 0
  let runErrors = new Map<string, string>()
  let expanded = new Set<string>()
  let openedLocated = false
  let generation = 0
  let currentBranch = ''
  let boundWorkspaceId: string | undefined

  const setMeta = (text: string): void => {
    meta.textContent = text
    meta.title = text
  }

  const showError = (text: string): void => {
    content.replaceChildren()
    const message = element('div', 'message error', text)
    content.append(message)
  }

  const renderWarningList = (warnings: ScanWarning[]): HTMLElement => {
    const box = element('div', 'message warning')
    const list = element('ul', 'warning-list')
    for (const warning of warnings.slice(0, MAX_WARNINGS)) {
      const item = element('li', undefined, `${warning.path}：${clip(warning.message)}`)
      list.append(item)
    }
    box.append(list)
    if (warnings.length > MAX_WARNINGS) {
      box.append(element('div', undefined, `还有 ${warnings.length - MAX_WARNINGS} 条警告未显示`))
    }
    return box
  }

  const renderScript = (pkg: PackageInfo, script: PackageScript): HTMLElement => {
    const row = element('div', 'script')
    const text = element('div', 'script-text')
    text.append(element('div', 'script-name', script.name))
    const command = clip(script.command)
    const commandNode = element('div', 'script-command', command)
    commandNode.title = command
    text.append(commandNode)
    const key = scriptKey(pkg, script)
    const failure = runErrors.get(key)
    if (failure) text.append(element('div', 'script-error', failure))

    const play = element('button', 'play', runningKey === key ? '…' : '▶')
    play.title = `运行 ${script.name}`
    play.setAttribute('aria-label', `运行 ${script.name}`)
    play.disabled = runningKey !== ''
    play.addEventListener('click', () => {
      void run(pkg, script)
    })
    row.append(text, play)
    return row
  }

  const renderPackage = (pkg: PackageInfo): HTMLElement => {
    const details = element('details', 'package')
    details.open = expanded.has(pkg.dir)
    const summary = element('summary')
    summary.append(element('span', 'caret', '▶'))
    summary.append(element('span', 'package-name', pkg.name))
    summary.append(element('span', 'package-path', packageLabel(pkg)))
    summary.append(element('span', 'badge', pkg.packageManager))
    details.append(summary)
    details.addEventListener('toggle', () => {
      if (details.open) expanded.add(pkg.dir)
      else expanded.delete(pkg.dir)
    })

    const scripts = element('div', 'scripts')
    for (const script of pkg.scripts) scripts.append(renderScript(pkg, script))
    details.append(scripts)
    return details
  }

  const renderSearch = (loaded: LoadedScan, normalized: string): HTMLElement => {
    const box = element('div', 'result')
    const results: { pkg: PackageInfo; script: PackageScript }[] = []
    for (const pkg of loaded.packages) {
      for (const script of pkg.scripts) {
        if (matchesQuery(pkg, script, normalized)) results.push({ pkg, script })
      }
    }
    if (results.length === 0) {
      box.append(element('div', 'empty', `没有匹配“${query.trim()}”的脚本`))
      return box
    }
    for (const entry of results.slice(0, MAX_SEARCH_RESULTS)) {
      const row = renderScript(entry.pkg, entry.script)
      const path = element('div', 'script-command', packageLabel(entry.pkg))
      row.querySelector('.script-text')?.prepend(path)
      box.append(row)
    }
    if (results.length > MAX_SEARCH_RESULTS) {
      box.append(
        element('div', 'truncated', `还有 ${results.length - MAX_SEARCH_RESULTS} 条，继续输入缩小范围`)
      )
    }
    return box
  }

  const renderPackages = (loaded: LoadedScan): HTMLElement => {
    const box = element('div', 'result')
    const path = element('div', 'result-path', loaded.workspace.path)
    path.title = loaded.workspace.path
    box.append(path)

    let rows = 0
    let shownPackages = 0
    for (const pkg of loaded.packages) {
      if (rows >= MAX_SCRIPT_ROWS) break
      const remaining = MAX_SCRIPT_ROWS - rows
      const scripts = pkg.scripts.slice(0, remaining)
      if (scripts.length === 0) continue
      box.append(renderPackage({ ...pkg, scripts }))
      rows += scripts.length
      shownPackages += 1
      if (scripts.length < pkg.scripts.length) {
        box.append(element('div', 'truncated', '已达到显示上限，请用搜索查找其余脚本。'))
        break
      }
    }

    if (loaded.packages.length > shownPackages) {
      box.append(
        element(
          'div',
          'truncated',
          `为保持流畅，已显示 ${shownPackages} 个包；还有 ${loaded.packages.length - shownPackages} 个包，请用搜索查找。`
        )
      )
    }
    if (loaded.truncated) {
      const reason =
        loaded.truncatedReason === 'time'
          ? '扫描时间达到上限'
          : loaded.truncatedReason === 'packages'
            ? '包数量达到上限'
            : '脚本数量达到上限'
      box.append(element('div', 'truncated', `${reason}，结果不完整。`))
    }
    if (loaded.warnings.length > 0) box.append(renderWarningList(loaded.warnings))
    return box
  }

  const render = (): void => {
    const current = result
    refresh.disabled = loading
    search.disabled = loading || current === null
    badge.hidden = current === null
    if (current) {
      badge.textContent = `${current.packages.length} 个包 · ${countScripts(current.packages)} 个脚本`
    }

    if (!current) {
      if (error) showError(error)
      else content.replaceChildren(element('div', 'empty', '正在扫描 package.json…'))
      return
    }

    const normalized = query.trim().toLowerCase()
    if (normalized) {
      content.replaceChildren(renderSearch(current, normalized))
      return
    }
    if (current.packages.length === 0) {
      const empty = element('div', 'empty')
      empty.append(element('strong', undefined, '没有 npm scripts'))
      empty.append(
        element('div', undefined, '当前工作区没有可运行的 package.json 脚本。修改 package.json 后点右上角刷新。')
      )
      content.replaceChildren(empty)
      if (current.warnings.length > 0) content.append(renderWarningList(current.warnings))
      return
    }
    content.replaceChildren(renderPackages(current))
  }

  const setIdleMeta = (loaded: LoadedScan, note = ''): void => {
    const total = countScripts(loaded.packages)
    setMeta(
      `${loaded.workspace.name} · ${total} 个脚本 · ${loaded.elapsedMs} ms${note ? ` · ${note}` : ''}`
    )
  }

  const locateOpenedPackage = async (
    scan: LoadedScan
  ): Promise<{ dir?: string; matches: number }> => {
    if (!documentPromise) return { matches: 0 }
    const document = await documentPromise
    if (!document || document.content.kind !== 'text' || !document.content.text) {
      return { matches: 0 }
    }
    try {
      const located = await orca.plugin.request('packageScripts.locate', {
        workspaceId: scan.workspace.id,
        text: document.content.text
      })
      return located.ok
        ? { dir: located.packageDir, matches: located.matches ?? 1 }
        : { matches: 0 }
    } catch {
      return { matches: 0 }
    }
  }

  const load = async (force: boolean): Promise<void> => {
    const requestGeneration = ++generation
    loading = true
    error = ''
    render()
    try {
      const next = await orca.plugin.request('packageScripts.scan', {
        ...(boundWorkspaceId ? { workspaceId: boundWorkspaceId } : {}),
        ...(currentBranch ? { branch: currentBranch } : {}),
        force
      })
      if (requestGeneration !== generation) return
      if (!next.ok) {
        result = null
        error = next.message
        setMeta(next.code === 'unsupported_host' ? '仅支持本地工作区' : '扫描失败')
        return
      }
      const shouldLocate = !openedLocated && !next.truncated && next.packages.length > 0
      const located = shouldLocate ? await locateOpenedPackage(next) : undefined
      if (requestGeneration !== generation) return
      result = next
      boundWorkspaceId = next.workspace.id
      currentBranch = next.workspace.branch ?? ''
      if (shouldLocate) {
        openedLocated = true
        expanded.add(located?.dir ?? next.packages[0].dir)
      }
      const note =
        located && located.matches > 1
          ? `${located.matches} 个 package.json 内容相同，已展开第一个`
          : ''
      setIdleMeta(next, note)
    } catch (requestError) {
      if (requestGeneration !== generation) return
      result = null
      error = requestError instanceof Error ? requestError.message : String(requestError)
      setMeta('扫描失败')
    } finally {
      if (requestGeneration === generation) {
        loading = false
        render()
      }
    }
  }

  const run = async (pkg: PackageInfo, script: PackageScript): Promise<void> => {
    const current = result
    if (!current || runningKey) return
    const key = scriptKey(pkg, script)
    const runToken = ++runSequence
    runningKey = key
    runErrors.delete(key)
    render()
    const runGeneration = generation
    try {
      const answer: RunResult = await orca.plugin.request('packageScripts.run', {
        workspaceId: current.workspace.id,
        packageDir: pkg.dir,
        script: script.name
      })
      if (runGeneration !== generation) return
      if (!answer.ok) runErrors.set(key, answer.message)
    } catch (runError) {
      if (runGeneration !== generation) return
      runErrors.set(key, runError instanceof Error ? runError.message : String(runError))
    } finally {
      // A refresh may bump `generation` while the terminal request is still in flight; the
      // spinner must still clear, but an older run must not clear a newer run's spinner.
      if (runToken === runSequence) {
        runningKey = ''
        render()
      }
    }
  }

  search.addEventListener('input', () => {
    query = search.value
    render()
  })
  refresh.addEventListener('click', () => {
    void load(true)
  })

  orca.on('workspace.changed', ({ context }) => {
    // This editor is bound to the package.json it was opened for. A different focused
    // workspace must not replace its content; only a branch change in the same workspace
    // needs a rescan. Opening/closing a terminal fires this event too and is ignored.
    if (!result) return
    const workspaceId = context?.workspaceId ?? ''
    if (workspaceId !== result.workspace.id) return
    const branch = context?.branch ?? ''
    if (branch === currentBranch) return
    currentBranch = branch
    query = ''
    search.value = ''
    expanded = new Set()
    openedLocated = false
    runErrors = new Map()
    runningKey = ''
    void load(false)
  })
  orca.settings.onDidChange(() => {
    void load(true)
  })

  void load(false)
}
