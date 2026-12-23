import { mountWorker, test } from 'orca/testing'
import assert from 'node:assert/strict'
import {
  compactHomePath,
  expandHomePath,
  parseActiveBotFromTree,
  parseCustomMappings,
  resolveTargetForBot,
  upsertCustomMapping,
  type BotEntry
} from './detect'
import * as workerMain from './worker'

const BOTS = new Map<string, BotEntry>([
  ['ops-butler', { displayName: 'ops-butler', dirName: 'bot-ops' }],
  ['tech-manager', { displayName: 'tech-manager', dirName: 'tech-manager' }],
  ['DesignBot', { displayName: 'DesignBot', dirName: 'design' }]
])

test('detects active bot from right-sidebar header next to edit avatar button', () => {
  const tree = [
    '0 standard window Orca',
    '\t\t36 container',
    '\t\t\t38 text DesignBot',
    '\t\t98 sortable tech-manager: thread title',
    '\t\t391 container',
    '\t\t\t392 pop up button 编辑 bot 头像',
    '\t\t\t393 text ops-butler',
    '\t\t\t395 button Bot 设置…'
  ].join('\n')
  const hit = parseActiveBotFromTree(tree, BOTS)
  assert.equal(hit?.dirName, 'bot-ops')
})

test('detects active bot from conversation container when right sidebar is closed', () => {
  const tree = [
    '0 standard window Orca',
    '\t107 container 对话',
    '\t\t108 container',
    '\t\t\t120 button tech-manager, 工作了 12 秒, 切换回合详情',
    '\t\t\t150 image tech-manager',
    '\t373 text entry area 有问题尽管问'
  ].join('\n')
  const hit = parseActiveBotFromTree(tree, BOTS)
  assert.equal(hit?.dirName, 'tech-manager')
})

test('resolves default rootDir, customMappings overrides, and empty root picker state', () => {
  const home = '/Users/alice'
  const bot = { displayName: 'DesignBot', dirName: 'design' }

  // 1. Default ~/Documents/orca-bots/<dir>
  const def = resolveTargetForBot(
    bot,
    { rootDir: '~/Documents/orca-bots', customMappings: '' },
    home
  )
  assert.equal(def.kind, 'path')
  if (def.kind === 'path') {
    assert.equal(def.targetPath, '/Users/alice/Documents/orca-bots/design')
    assert.equal(def.displayPath, '~/Documents/orca-bots/design')
  }

  // 2. Per-bot custom mapping overrides rootDir
  const mapped = resolveTargetForBot(
    bot,
    {
      rootDir: '~/Documents/orca-bots',
      customMappings: '# comment\nDesignBot = ~/Desktop/design-assets\n'
    },
    home
  )
  assert.equal(mapped.kind, 'path')
  if (mapped.kind === 'path') {
    assert.equal(mapped.targetPath, '/Users/alice/Desktop/design-assets')
    assert.equal(mapped.displayPath, '~/Desktop/design-assets')
  }

  // 3. Empty rootDir triggers first-run folder picker
  const empty = resolveTargetForBot(bot, { rootDir: '  ', customMappings: '' }, home)
  assert.equal(empty.kind, 'needs-root-picker')

  // 4. Upsert custom mapping preserves existing entries
  const next = upsertCustomMapping('docs-bot = ~/code/docs', 'DesignBot', '~/Desktop/design')
  const parsed = parseCustomMappings(next, home)
  assert.equal(parsed.get('docs-bot'), '/Users/alice/code/docs')
  assert.equal(parsed.get('DesignBot'), '/Users/alice/Desktop/design')
  assert.equal(compactHomePath(expandHomePath('~/Documents/orca-bots', home), home), '~/Documents/orca-bots')
})

test('worker activates cleanly with settings:own capability and zero host refusals', async () => {
  process.env.ORCA_PLUGIN_TEST = '1'
  try {
    const worker = await mountWorker(workerMain)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    delete process.env.ORCA_PLUGIN_TEST
  }
})
