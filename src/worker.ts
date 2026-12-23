import type { OrcaWorkerApi } from 'orca/worker'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  compactHomePath,
  expandHomePath,
  resolveTargetForBot,
  upsertCustomMapping,
  type BotEntry,
  type FolderPluginConfig
} from './detect'

const STATUS_ID = 'open-finder'
const DEFAULT_LABEL = 'Finder'
const DEFAULT_ROOT_DIR = '~/Documents/orca-bots'

// Persistent macOS Accessibility micro-helper (~18ms per lookup, works across Spaces, zero readline dependency).
const PY_AX_DAEMON = `
import sys, json, time, ctypes, subprocess

app_svc = ctypes.cdll.LoadLibrary("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
cf = ctypes.cdll.LoadLibrary("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")

cf.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]
cf.CFStringCreateWithCString.restype = ctypes.c_void_p
cf.CFStringGetLength.argtypes = [ctypes.c_void_p]
cf.CFStringGetLength.restype = ctypes.c_long
cf.CFStringGetCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32]
cf.CFStringGetCString.restype = ctypes.c_bool
cf.CFArrayGetCount.argtypes = [ctypes.c_void_p]
cf.CFArrayGetCount.restype = ctypes.c_long
cf.CFArrayGetValueAtIndex.argtypes = [ctypes.c_void_p, ctypes.c_long]
cf.CFArrayGetValueAtIndex.restype = ctypes.c_void_p
cf.CFGetTypeID.argtypes = [ctypes.c_void_p]
cf.CFGetTypeID.restype = ctypes.c_ulong
cf.CFStringGetTypeID.restype = ctypes.c_ulong
cf.CFArrayGetTypeID.restype = ctypes.c_ulong
cf.CFRelease.argtypes = [ctypes.c_void_p]

app_svc.AXUIElementCreateApplication.argtypes = [ctypes.c_int]
app_svc.AXUIElementCreateApplication.restype = ctypes.c_void_p
app_svc.AXUIElementCopyAttributeValue.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
app_svc.AXUIElementCopyAttributeValue.restype = ctypes.c_int
app_svc.AXUIElementSetAttributeValue.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
app_svc.AXUIElementSetAttributeValue.restype = ctypes.c_int

STR_ID, ARR_ID, kUTF8 = cf.CFStringGetTypeID(), cf.CFArrayGetTypeID(), 0x08000100
def cfstr(s): return cf.CFStringCreateWithCString(None, s.encode("utf-8"), kUTF8)

A_FOC_WIN = cfstr("AXFocusedWindow")
A_MAIN_WIN = cfstr("AXMainWindow")
A_WINS = cfstr("AXWindows")
A_KIDS = cfstr("AXChildren")
A_ROLE = cfstr("AXRole")
A_TITLE = cfstr("AXTitle")
A_DESC = cfstr("AXDescription")
A_VAL = cfstr("AXValue")
A_MANUAL = cfstr("AXManualAccessibility")
K_TRUE = ctypes.c_void_p.in_dll(cf, "kCFBooleanTrue")

def attr_str(el, attr):
    out = ctypes.c_void_p()
    if app_svc.AXUIElementCopyAttributeValue(el, attr, ctypes.byref(out)) == 0 and out.value:
        s = ""
        if cf.CFGetTypeID(out.value) == STR_ID:
            n = cf.CFStringGetLength(out.value) * 4 + 4
            buf = ctypes.create_string_buffer(n)
            if cf.CFStringGetCString(out.value, buf, n, kUTF8):
                s = buf.value.decode("utf-8", "ignore")
        cf.CFRelease(out.value)
        return s
    return ""

cached_pid = None

def get_orca_window(hint_pid=None):
    global cached_pid
    if hint_pid and not cached_pid:
        cached_pid = int(hint_pid)
    for _ in range(2):
        if not cached_pid:
            try:
                out = subprocess.check_output(["/usr/bin/pgrep", "-x", "Orca"]).splitlines()
                if out: cached_pid = int(out[0])
            except Exception:
                return None, None
        if not cached_pid:
            return None, None
        app = app_svc.AXUIElementCreateApplication(cached_pid)
        app_svc.AXUIElementSetAttributeValue(app, A_MANUAL, K_TRUE)
        for attr in (A_FOC_WIN, A_MAIN_WIN):
            wout = ctypes.c_void_p()
            if app_svc.AXUIElementCopyAttributeValue(app, attr, ctypes.byref(wout)) == 0 and wout.value:
                return app, wout.value
        wout = ctypes.c_void_p()
        if app_svc.AXUIElementCopyAttributeValue(app, A_WINS, ctypes.byref(wout)) == 0 and wout.value:
            if cf.CFGetTypeID(wout.value) == ARR_ID and cf.CFArrayGetCount(wout.value) > 0:
                win = cf.CFArrayGetValueAtIndex(wout.value, 0)
                return app, win
            cf.CFRelease(wout.value)
        cf.CFRelease(app)
        cached_pid = None
    return None, None

def scan_once(win, bots):
    armed = False
    found = None
    chat_container = None
    nodes = 0

    def walk_rev(el, depth=0):
        nonlocal armed, found, chat_container, nodes
        if depth > 26 or found:
            return
        nodes += 1
        val = attr_str(el, A_VAL)
        title = attr_str(el, A_TITLE)
        desc = attr_str(el, A_DESC)
        s = val or title or desc
        if s:
            if not chat_container and (s == "对话" or s == "Conversation"):
                if attr_str(el, A_ROLE) == "AXGroup":
                    chat_container = el
            if "Bot 设置" in s or "Bot settings" in s:
                armed = True
            elif armed and s in bots:
                found = s
                return
            elif armed and ("编辑 bot 头像" in s or "Edit bot avatar" in s):
                armed = False
            elif "为你接手任务时" in s or "picks up work" in s or "takes on work" in s:
                for b in bots:
                    if f"当 {b} 为你接手任务时" in s or f"When {b} picks up work" in s or f"When {b} takes on work" in s:
                        found = b
                        return
        kout = ctypes.c_void_p()
        if app_svc.AXUIElementCopyAttributeValue(el, A_KIDS, ctypes.byref(kout)) == 0 and kout.value:
            if cf.CFGetTypeID(kout.value) == ARR_ID:
                cnt = cf.CFArrayGetCount(kout.value)
                for i in range(cnt - 1, -1, -1):
                    walk_rev(cf.CFArrayGetValueAtIndex(kout.value, i), depth + 1)
                    if found:
                        break
            cf.CFRelease(kout.value)

    walk_rev(win)

    if not found and chat_container:
        def walk_chat(el, depth=0):
            nonlocal found
            if depth > 14 or found:
                return
            s = attr_str(el, A_TITLE) or attr_str(el, A_DESC) or attr_str(el, A_VAL)
            if s:
                for b in bots:
                    if s == b or s.startswith(b + ","):
                        found = b
                        return
            kout = ctypes.c_void_p()
            if app_svc.AXUIElementCopyAttributeValue(el, A_KIDS, ctypes.byref(kout)) == 0 and kout.value:
                if cf.CFGetTypeID(kout.value) == ARR_ID:
                    cnt = cf.CFArrayGetCount(kout.value)
                    for i in range(cnt - 1, -1, -1):
                        walk_chat(cf.CFArrayGetValueAtIndex(kout.value, i), depth + 1)
                        if found:
                            break
                cf.CFRelease(kout.value)
        walk_chat(chat_container)

    return found, nodes

def query_active_bot(bots, hint_pid=None, warm_only=False):
    app, win = get_orca_window(hint_pid)
    if not win:
        return None, 0
    if warm_only:
        cf.CFRelease(app)
        return None, 0
    found, nodes = scan_once(win, bots)
    if not found and nodes <= 8:
        time.sleep(0.12)
        found, nodes = scan_once(win, bots)
    cf.CFRelease(app)
    return found, nodes

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    try:
        req = json.loads(raw)
        bots = set(req.get("bots") or [])
        res, nodes = query_active_bot(bots, req.get("pid"), bool(req.get("warm")))
        sys.stdout.write(json.dumps({"bot": res, "nodes": nodes}) + "\\n")
        sys.stdout.flush()
    except Exception as e:
        sys.stdout.write(json.dumps({"bot": None, "err": str(e)}) + "\\n")
        sys.stdout.flush()
`

function loadBotEntries(rootDirExpanded: string): Map<string, BotEntry & { mtimeMs: number }> {
  const home = homedir()
  const botsRoot = join(home, '.orca', 'bots')
  const map = new Map<string, BotEntry & { mtimeMs: number }>()

  let dirs: string[] = []
  try {
    dirs = readdirSync(botsRoot)
  } catch {
    return map
  }

  for (const dirName of dirs) {
    const botJsonPath = join(botsRoot, dirName, 'bot.json')
    if (!existsSync(botJsonPath)) continue
    try {
      const parsed = JSON.parse(readFileSync(botJsonPath, 'utf8')) as { name?: unknown }
      const displayName = typeof parsed?.name === 'string' ? parsed.name.trim() : ''
      if (!displayName) continue
      const mtimeMs = statSync(botJsonPath, { throwIfNoEntry: false })?.mtimeMs ?? 0
      const existing = map.get(displayName)
      if (existing) {
        const existingHasDir = rootDirExpanded
          ? existsSync(join(rootDirExpanded, existing.dirName))
          : false
        const candidateHasDir = rootDirExpanded
          ? existsSync(join(rootDirExpanded, dirName))
          : false
        if (existingHasDir && !candidateHasDir) continue
        if (existingHasDir === candidateHasDir && existing.mtimeMs >= mtimeMs) continue
      }
      map.set(displayName, { displayName, dirName, mtimeMs })
    } catch {
      // ignore malformed bot.json
    }
  }
  return map
}

class FastAxClient {
  private proc: ChildProcessWithoutNullStreams | null = null
  private pending: Array<(reply: { bot: string | null; nodes?: number; err?: string }) => void> = []
  private stdoutBuf = ''

  constructor(eagerStart = true) {
    if (eagerStart) this.ensureStarted()
  }

  private ensureStarted() {
    if (this.proc || process.platform !== 'darwin') return
    const pyBin = existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3'
    try {
      const child = spawn(pyBin, ['-u', '-c', PY_AX_DAEMON], {
        stdio: ['pipe', 'pipe', 'pipe']
      })
      child.stdout.on('data', (chunk: Buffer | string) => {
        this.stdoutBuf += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
        let nl = this.stdoutBuf.indexOf('\n')
        while (nl >= 0) {
          const line = this.stdoutBuf.slice(0, nl).trim()
          this.stdoutBuf = this.stdoutBuf.slice(nl + 1)
          nl = this.stdoutBuf.indexOf('\n')
          if (!line) continue
          const waiter = this.pending.shift()
          if (!waiter) continue
          try {
            const parsed = JSON.parse(line) as { bot?: unknown; nodes?: unknown; err?: unknown }
            waiter({
              bot: typeof parsed?.bot === 'string' ? parsed.bot : null,
              nodes: typeof parsed?.nodes === 'number' ? parsed.nodes : undefined,
              err: typeof parsed?.err === 'string' ? parsed.err : undefined
            })
          } catch {
            waiter({ bot: null })
          }
        }
      })
      const cleanup = () => {
        this.proc = null
        this.stdoutBuf = ''
        while (this.pending.length > 0) {
          this.pending.shift()?.({ bot: null })
        }
      }
      child.on('exit', cleanup)
      child.on('error', cleanup)
      this.proc = child
    } catch {
      this.proc = null
    }
  }

  query(
    botNames: string[],
    warm = false,
    timeoutMs = 450
  ): Promise<{ bot: string | null; nodes?: number; err?: string }> {
    this.ensureStarted()
    if (!this.proc) return Promise.resolve({ bot: null })
    return new Promise((resolve) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        const idx = this.pending.indexOf(onReply)
        if (idx >= 0) this.pending.splice(idx, 1)
        resolve({ bot: null, err: 'timeout' })
      }, timeoutMs)

      const onReply = (reply: { bot: string | null; nodes?: number; err?: string }) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(reply)
      }

      this.pending.push(onReply)
      try {
        this.proc!.stdin.write(JSON.stringify({ bots: botNames, pid: process.ppid, warm }) + '\n')
      } catch {
        const idx = this.pending.indexOf(onReply)
        if (idx >= 0) this.pending.splice(idx, 1)
        clearTimeout(timer)
        resolve({ bot: null })
      }
    })
  }

  dispose() {
    if (this.proc) {
      try {
        this.proc.stdin.end()
        this.proc.kill()
      } catch {
        // ignore
      }
      this.proc = null
    }
  }
}

function chooseFolderDialog(promptText: string, defaultLocation?: string): Promise<string | null> {
  if (process.platform !== 'darwin') return Promise.resolve(null)
  const startDir =
    defaultLocation && statSync(defaultLocation, { throwIfNoEntry: false })?.isDirectory()
      ? defaultLocation
      : join(homedir(), 'Documents')
  const safePrompt = promptText.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  const safeDir = startDir.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  const script = `POSIX path of (choose folder with prompt "${safePrompt}" default location (POSIX file "${safeDir}"))`

  return new Promise((resolve) => {
    try {
      const child = spawn('/usr/bin/osascript', ['-e', script], {
        stdio: ['ignore', 'pipe', 'ignore']
      })
      let out = ''
      child.stdout.on('data', (chunk: Buffer | string) => {
        out += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      })
      child.on('exit', (code) => {
        if (code !== 0) return resolve(null)
        const trimmed = out.trim().replace(/\/+$/, '')
        resolve(trimmed || null)
      })
      child.on('error', () => resolve(null))
    } catch {
      resolve(null)
    }
  })
}

function ensureAndOpenInFinder(dirPath: string, autoCreate: boolean): boolean {
  let isDir = statSync(dirPath, { throwIfNoEntry: false })?.isDirectory() ?? false
  if (!isDir && autoCreate) {
    try {
      mkdirSync(dirPath, { recursive: true, mode: 0o700 })
      isDir = true
    } catch {
      isDir = false
    }
  }
  if (!isDir) return false

  const [cmd, args] =
    process.platform === 'darwin'
      ? ['/usr/bin/open', [dirPath]]
      : process.platform === 'win32'
        ? ['explorer.exe', [dirPath]]
        : ['xdg-open', [dirPath]]
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true })
    child.on('error', () => undefined)
    child.unref()
    return true
  } catch {
    return false
  }
}

let axClient: FastAxClient | null = null

export function deactivate() {
  axClient?.dispose()
  axClient = null
}

export default function activate(orca: OrcaWorkerApi) {
  const isMockTest = process.env.ORCA_PLUGIN_TEST === '1'
  axClient = new FastAxClient(!isMockTest)
  let resetTimer: ReturnType<typeof setTimeout> | null = null

  const cachedConfig: FolderPluginConfig = {
    rootDir: DEFAULT_ROOT_DIR,
    autoCreate: true,
    customMappings: ''
  }

  async function refreshSettings() {
    try {
      const all = await orca.settings.get()
      cachedConfig.rootDir =
        typeof all.rootDir === 'string' ? all.rootDir : DEFAULT_ROOT_DIR
      cachedConfig.autoCreate =
        typeof all.autoCreate === 'boolean' ? all.autoCreate : true
      cachedConfig.customMappings =
        typeof all.customMappings === 'string' ? all.customMappings : ''
    } catch {
      // keep defaults if settings unavailable
    }
  }

  void refreshSettings()
  orca.settings.onDidChange(() => {
    void refreshSettings()
  })

  void orca.host
    .call('statusBar.update', { id: STATUS_ID, text: DEFAULT_LABEL, tone: 'neutral' })
    .catch(() => undefined)

  if (!isMockTest) {
    void (async () => {
      const t0 = Date.now()
      await refreshSettings()
      const home = homedir()
      const bots = loadBotEntries(expandHomePath(cachedConfig.rootDir, home))
      const res = await axClient?.query([...bots.keys()], false, 800)
      orca.log(
        `warm+check (${Date.now() - t0}ms): bot=${res?.bot ?? 'null'} nodes=${res?.nodes ?? 0} root=${cachedConfig.rootDir} err=${res?.err ?? ''}`
      )
    })()
  }

  function flashStatus(text: string, tone: 'neutral' | 'success' | 'warning') {
    if (resetTimer) {
      clearTimeout(resetTimer)
      resetTimer = null
    }
    void orca.host.call('statusBar.update', { id: STATUS_ID, text, tone }).catch(() => undefined)
    resetTimer = setTimeout(() => {
      void orca.host
        .call('statusBar.update', { id: STATUS_ID, text: DEFAULT_LABEL, tone: 'neutral' })
        .catch(() => undefined)
    }, 1800)
  }

  async function detectCurrentBot(): Promise<BotEntry | null> {
    const home = homedir()
    const bots = loadBotEntries(expandHomePath(cachedConfig.rootDir, home))
    if (bots.size === 0) return null
    const res = await axClient?.query([...bots.keys()], false, 450)
    return res?.bot ? bots.get(res.bot) ?? null : null
  }

  async function handleChooseRoot(): Promise<string> {
    if (process.platform !== 'darwin') {
      flashStatus('请在插件设置填写总文件夹', 'warning')
      return '当前系统不支持原生选目录弹窗，请在「设置 → 插件」中填写默认总文件夹路径'
    }
    const home = homedir()
    const currentExpanded = expandHomePath(cachedConfig.rootDir, home)
    const chosen = await chooseFolderDialog(
      '请选择存放各个 Bot 资料的「总文件夹」（每个 Bot 会在里面对应一个同名子文件夹）',
      currentExpanded || join(home, 'Documents')
    )
    if (!chosen) return '已取消选择默认总文件夹'
    const compact = compactHomePath(chosen, home)
    cachedConfig.rootDir = compact
    await orca.settings.set('rootDir', compact)
    flashStatus(`已设总目录 ${compact}`, 'success')
    return `默认总文件夹已更新为 ${compact}`
  }

  async function handleBindCurrentBot(): Promise<string> {
    if (process.platform !== 'darwin') {
      flashStatus('当前仅支持 macOS 识别 Bot', 'warning')
      return '自动识别当前 Bot 与弹窗选目录仅支持 macOS'
    }
    const home = homedir()
    const entry = await detectCurrentBot()
    if (!entry) {
      flashStatus('请先切到某个 Bot 页面', 'warning')
      return '未识别到当前正在查看的 Bot，请先点进某个 Bot 对话页再试'
    }
    const chosen = await chooseFolderDialog(
      `请为 Bot「${entry.displayName}」选择单独关联的文件夹`,
      expandHomePath(cachedConfig.rootDir, home) || home
    )
    if (!chosen) return '已取消单独指定目录'
    const compact = compactHomePath(chosen, home)
    const nextMappings = upsertCustomMapping(
      cachedConfig.customMappings,
      entry.displayName,
      compact
    )
    cachedConfig.customMappings = nextMappings
    await orca.settings.set('customMappings', nextMappings)
    ensureAndOpenInFinder(chosen, false)
    flashStatus(`已绑定 ${entry.displayName}`, 'success')
    return `已将「${entry.displayName}」单独绑定到 ${compact}`
  }

  async function handleOpenMain(): Promise<string> {
    const t0 = Date.now()
    const home = homedir()
    const entry = await detectCurrentBot()
    let resolved = resolveTargetForBot(entry, cachedConfig, home)

    if (resolved.kind === 'needs-root-picker') {
      if (process.platform !== 'darwin') {
        flashStatus('请在插件设置填写总文件夹', 'warning')
        return '尚未设置默认总文件夹，请在「设置 → 插件」中填写路径'
      }
      const chosen = await chooseFolderDialog(
        '首次使用：请选择存放各个 Bot 资料的「总文件夹」（选一次自动记住）',
        join(home, 'Documents')
      )
      if (!chosen) {
        flashStatus('未设置总文件夹', 'warning')
        return '尚未设置默认总文件夹'
      }
      const compact = compactHomePath(chosen, home)
      cachedConfig.rootDir = compact
      await orca.settings.set('rootDir', compact)
      resolved = resolveTargetForBot(entry, cachedConfig, home)
    }

    if (resolved.kind !== 'path') {
      return '未能解析目标文件夹'
    }

    let targetPath = resolved.targetPath
    let label = resolved.displayPath
    let ok = ensureAndOpenInFinder(targetPath, cachedConfig.autoCreate)

    // If autoCreate is off and the bot subfolder doesn't exist yet, fall back to rootDir if it exists
    if (!ok && !cachedConfig.autoCreate && resolved.isBotSpecific) {
      const rootExpanded = expandHomePath(cachedConfig.rootDir, home)
      if (rootExpanded && ensureAndOpenInFinder(rootExpanded, false)) {
        targetPath = rootExpanded
        label = compactHomePath(rootExpanded, home)
        ok = true
      }
    }

    orca.log(`open (${Date.now() - t0}ms): bot=${entry?.displayName ?? 'root'} -> ${label}`)
    if (ok) {
      flashStatus(`已打开 ${label}`, 'success')
      return `已在 Finder 打开 ${label}`
    }
    flashStatus(`目录不存在: ${label}`, 'warning')
    return `目录不存在（可在插件设置开启自动新建）: ${label}`
  }

  orca.commands.register('botFolder.openCurrent', () => handleOpenMain())
  orca.commands.register('botFolder.chooseRoot', () => handleChooseRoot())
  orca.commands.register('botFolder.bindCurrentBot', () => handleBindCurrentBot())
  orca.commands.register('botFolder.openRoot', async () => {
    const home = homedir()
    const rootExpanded = expandHomePath(cachedConfig.rootDir, home)
    if (!rootExpanded) {
      return handleChooseRoot()
    }
    const label = compactHomePath(rootExpanded, home)
    const ok = ensureAndOpenInFinder(rootExpanded, cachedConfig.autoCreate)
    flashStatus(ok ? `已打开 ${label}` : `未找到 ${label}`, ok ? 'success' : 'warning')
    return ok ? `已在 Finder 打开 ${label}` : `未找到总目录: ${label}`
  })
}
