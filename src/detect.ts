import { isAbsolute, join, resolve } from 'node:path'

export interface BotEntry {
  displayName: string
  dirName: string
}

export interface FolderPluginConfig {
  rootDir: string
  autoCreate: boolean
  customMappings: string
}

export type ResolvedBotTarget =
  | {
      kind: 'path'
      targetPath: string
      displayPath: string
      isBotSpecific: boolean
    }
  | {
      kind: 'needs-root-picker'
    }

export function expandHomePath(raw: string, home: string): string {
  let s = raw.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim()
  }
  if (!s) return ''
  if (s === '~') return home
  if (s.startsWith('~/') || s.startsWith('~\\')) {
    return resolve(home, s.slice(2))
  }
  if (s === '$HOME') return home
  if (s.startsWith('$HOME/')) {
    return resolve(home, s.slice(6))
  }
  return isAbsolute(s) ? resolve(s) : resolve(home, s)
}

export function compactHomePath(absPath: string, home: string): string {
  const cleanAbs = resolve(absPath)
  const cleanHome = resolve(home)
  if (cleanAbs === cleanHome) return '~'
  if (cleanAbs.startsWith(cleanHome + '/')) {
    return '~/' + cleanAbs.slice(cleanHome.length + 1)
  }
  return cleanAbs
}

export function parseCustomMappings(text: string, home: string): Map<string, string> {
  const map = new Map<string, string>()
  if (!text) return map
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('//')) continue
    const eqIdx = line.indexOf('=')
    if (eqIdx <= 0) continue
    const key = line.slice(0, eqIdx).trim()
    const rawVal = line.slice(eqIdx + 1).trim()
    if (!key || !rawVal) continue
    const expanded = expandHomePath(rawVal, home)
    if (expanded) {
      map.set(key, expanded)
    }
  }
  return map
}

export function upsertCustomMapping(
  existingText: string,
  botKey: string,
  newDisplayPath: string
): string {
  const lines = existingText ? existingText.split(/\r?\n/) : []
  let replaced = false
  const updated = lines.map((rawLine) => {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return rawLine
    const eqIdx = trimmed.indexOf('=')
    if (eqIdx <= 0) return rawLine
    const key = trimmed.slice(0, eqIdx).trim()
    if (key === botKey) {
      replaced = true
      return `${botKey} = ${newDisplayPath}`
    }
    return rawLine
  })
  if (!replaced) {
    if (updated.length > 0 && updated[updated.length - 1].trim() !== '') {
      updated.push(`${botKey} = ${newDisplayPath}`)
    } else if (updated.length === 0 || (updated.length === 1 && updated[0] === '')) {
      return `${botKey} = ${newDisplayPath}`
    } else {
      updated.push(`${botKey} = ${newDisplayPath}`)
    }
  }
  return updated.join('\n').trim()
}

export function resolveTargetForBot(
  entry: BotEntry | null,
  config: Pick<FolderPluginConfig, 'rootDir' | 'customMappings'>,
  home: string
): ResolvedBotTarget {
  const mappings = parseCustomMappings(config.customMappings, home)
  if (entry) {
    const mapped = mappings.get(entry.displayName) ?? mappings.get(entry.dirName)
    if (mapped) {
      return {
        kind: 'path',
        targetPath: mapped,
        displayPath: compactHomePath(mapped, home),
        isBotSpecific: true
      }
    }
  }

  const rootExpanded = expandHomePath(config.rootDir, home)
  if (!rootExpanded) {
    return { kind: 'needs-root-picker' }
  }

  if (!entry) {
    return {
      kind: 'path',
      targetPath: rootExpanded,
      displayPath: compactHomePath(rootExpanded, home),
      isBotSpecific: false
    }
  }

  let targetPath: string
  if (config.rootDir.includes('{dir}') || config.rootDir.includes('{name}')) {
    const templated = config.rootDir
      .replaceAll('{dir}', entry.dirName)
      .replaceAll('{name}', entry.displayName)
    targetPath = expandHomePath(templated, home)
  } else {
    targetPath = join(rootExpanded, entry.dirName)
  }

  return {
    kind: 'path',
    targetPath,
    displayPath: compactHomePath(targetPath, home),
    isBotSpecific: true
  }
}

function countIndent(line: string): number {
  let n = 0
  while (n < line.length && line[n] === '\t') n++
  return n
}

/**
 * Extracts the currently viewed Bot's displayName from an Orca window accessibility snapshot.
 */
export function parseActiveBotFromTree(
  treeText: string,
  botsByName: ReadonlyMap<string, BotEntry>
): BotEntry | null {
  if (!treeText || botsByName.size === 0) return null
  const lines = treeText.split(/\r?\n/)

  // 1. Primary signal: Right-sidebar Bot Home header (right after "编辑 bot 头像" / "Edit bot avatar")
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (trimmed.includes('编辑 bot 头像') || trimmed.includes('Edit bot avatar')) {
      for (let j = i + 1; j <= Math.min(i + 3, lines.length - 1); j++) {
        const m = /^\d+\s+text\s+(.+)$/.exec(lines[j].trim())
        if (m) {
          const candidate = m[1].trim()
          const hit = botsByName.get(candidate)
          if (hit) return hit
        }
      }
    }
  }

  // 2. Secondary signal: Right-sidebar helper sentence ("当 <Bot> 为你接手任务时" / "When <Bot> picks up work")
  for (const line of lines) {
    const mZh = /当\s+(.+?)\s+为你接手任务时/.exec(line)
    if (mZh) {
      const hit = botsByName.get(mZh[1].trim())
      if (hit) return hit
    }
    const mEn = /When\s+(.+?)\s+(?:picks up|takes on)\s+work/.exec(line)
    if (mEn) {
      const hit = botsByName.get(mEn[1].trim())
      if (hit) return hit
    }
  }

  // 3. Fallback signal (works even when the right sidebar is collapsed):
  // Inside "container 对话" / "container Conversation", find the latest Bot message turn.
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (/^\d+\s+container\s+(对话|Conversation)$/.test(trimmed)) {
      const baseIndent = countIndent(lines[i])
      let lastHit: BotEntry | null = null
      for (let j = i + 1; j < lines.length; j++) {
        if (!lines[j].trim()) continue
        const indent = countIndent(lines[j])
        if (indent <= baseIndent) break
        const row = lines[j].trim()
        for (const [botName, entry] of botsByName) {
          if (
            row.includes(`button ${botName},`) ||
            row.includes(`container ${botName},`) ||
            row.endsWith(`image ${botName}`)
          ) {
            lastHit = entry
          }
        }
      }
      if (lastHit) return lastHit
    }
  }

  return null
}
