# Bot 工作目录一键直达 (`bot-work-folder`)

> **Platform / 平台支持**: **macOS** (`>= 1.4.300`)

毫秒级（~20ms）一键在 macOS **Finder** 中打开当前正在查看的 Orca Bot 专属资料目录 —— 点一下左下角 **`📁 Finder`** 状态栏按钮或按 **`⌘⌥O`** 即刻直达。

One-click **`📁 Finder`** status bar button and **`⌘⌥O`** shortcut to jump straight to the currently viewed Orca Bot's working folder in macOS Finder (~20ms).

---

## 核心特性 / Features

1. **一键直达当前 Bot 目录（~20ms）**
   - 自动识别当前 Orca 窗口正在查看的 Bot（兼容展开或收起右侧主页栏、兼容中英文界面），直接打开 `<默认总文件夹>/<bot目录名>`。
   - 若当前不在某个具体 Bot 页面，则直接打开默认总文件夹。
2. **开箱即用 + 自动建目录**
   - 默认总目录为 `~/Documents/orca-bots`。开启「自动帮我新建」后，新增的 Bot 第一次点 `Finder` 会自动创建专属文件夹（权限 `700`）并打开。
3. **支持可视化弹窗选目录 & 单 Bot 独立映射**
   - 若清空「默认总文件夹」，首次点击 `Finder` 会弹出 macOS 原生选目录窗口，选一次自动记住。
   - 如果个别老 Bot 的资料放在别处，可在设置里按 `Bot名 = 路径` 单独指定，或按 `⌘K` 运行 **「Bot 目录: 为当前 Bot 弹窗指定单独目录…」**。

---

## 安装 / Install

在 **Orca → 设置 (Settings) → 插件 (Plugins)** 中搜索 **`Bot 工作目录一键直达`** 或 **`bot-work-folder`** 点击安装；或使用命令行：

```bash
orca plugin install wangwenxiang/orca-bot-work-folder
```

> 说明：因插件需要在本机读取 `~/.orca/bots/*/bot.json` 名称映射并调用系统打开 Finder，首次安装或启用时 Orca 会提示确认 `trusted-worker` 与 `settings:own` 权限，确认一次即可。

---

## 设置说明 / Settings

打开 **Orca 设置 → 插件 → Bot 工作目录一键直达**：

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| **默认总文件夹** (`rootDir`) | `~/Documents/orca-bots` | 所有 Bot 默认在此目录下打开各自的同名子文件夹；留空则首次点击弹窗选择 |
| **子文件夹不存在时，自动帮我新建** (`autoCreate`) | 开启 (`true`) | 缺少子目录时自动新建并打开 |
| **个别 Bot 单独指定目录** (`customMappings`) | 空 | 每行一条 `Bot名 = 路径`（支持 Bot 显示名或 `~/.orca/bots/` 下的目录名） |

### 命令面板 (`⌘K`) 快捷动作

- **Bot 目录: 打开当前 Bot 的资料目录**（快捷键 `⌘⌥O`）
- **Bot 目录: 弹窗选择默认总文件夹…**
- **Bot 目录: 为当前 Bot 弹窗指定单独目录…**
- **Bot 目录: 打开默认总文件夹**

---

## License

MIT
