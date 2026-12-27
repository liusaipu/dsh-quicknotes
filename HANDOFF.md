# Quick Memo / dsh-quicknotes 交接说明

本文面向接手开发的人，说明仓库结构、当前状态、常用命令、发布流程和已经踩过的坑。

## 1. 项目位置与当前状态

- 本地仓库：`/Users/lobster/dsh-notes`
- 当前会话的工作目录 `/Users/lobster/myprojects/quiknotes` **不是**项目仓库，开发请进入上面的目录。
- 主分支：`main`
- 当前 HEAD：`6fcad8c chore: publish dsh-quicknotes 1.6.8 market entry`
- GitHub：<https://github.com/liusaipu/dsh-quicknotes>
- 当前版本：
  - DSH 插件 `dsh-quicknotes`：**1.6.8**
  - Quick Memo 桌面端：**0.7.8**
- 当前 Release：
  - 插件：[v1.6.8](https://github.com/liusaipu/dsh-quicknotes/releases/tag/v1.6.8)
  - 桌面端：[v0.7.8](https://github.com/liusaipu/dsh-quicknotes/releases/tag/v0.7.8)

这两个产品版本号独立维护，但共用邮箱同步协议。改一个产品的版本时，不要误把另一个版本号也当成同步版本。

## 2. 两个产品分别是什么

### DSH 插件

根目录就是插件源码：

- `client.js`：浏览器端 UI、Markdown/HTML 渲染、Mermaid/SVG 渲染、深色模式、提醒、设置、笔记本页面等
- `index.js`：Host 端，注册 HTTP API（`/flomo/api`、`/flomo/api/image`、`/flomo/vendor`），管理笔记本和同步
- `lib/store.js`：笔记存储、last-write-wins 合并、删除墓碑
- `lib/notebooks.js`：多笔记本注册表与迁移
- `lib/images.js`：图片保存、压缩后图片的读取
- `lib/sync.js`、`lib/imap.js`、`lib/mime.js`：IMAP 同步与邮件编解码
- `vendor/mermaid.min.js`：插件随包分发的 Mermaid runtime
- `cordis.patch.yml`、`locale/`、`icon.svg`：DSH bundle 配置与资源
- `package.json`：插件版本、依赖、导出、bundle 配置

插件不需要单独的前端打包步骤，改 `client.js` 后重新打 tarball 安装即可。详细功能说明看根目录 [README.md](README.md)。

### Quick Memo 桌面端

`desktop/` 是独立的 Tauri 2 + Rust 应用：

- `desktop/src/App.jsx`：React UI 和 Markdown/Mermaid/SVG 渲染
- `desktop/src/styles.css`：桌面端样式
- `desktop/src-tauri/src/lib.rs`：Tauri 命令入口
- `desktop/src-tauri/src/store.rs`：本地笔记存储、同步状态、迁移
- `desktop/src-tauri/src/sync.rs`、`mime.rs`：邮箱同步
- `desktop/src-tauri/tauri.conf.json`：窗口默认大小、打包配置、版本
- `desktop/src-tauri/Cargo.toml`：Rust 包版本和依赖
- `desktop/harness/`：在真实浏览器中验证渲染的测试页
- `desktop/README.md`：桌面端当前说明（已更新到当前版本）

桌面端 macOS / Windows 共用同一份前端和 Tauri 代码，Windows 安装包由 GitHub Actions 构建。

## 3. 本地开发与测试

依赖：

- Node.js / npm
- Rust / Cargo（桌面端）
- macOS 打包需要 Xcode 工具链
- 浏览器渲染测试可使用本机 Chrome；项目测试里用 jsdom 覆盖基础渲染逻辑

常用命令：

```bash
cd /Users/lobster/dsh-notes

# 插件测试（存储/合并/恢复、MIME 共享夹具、IMAP 缓冲、同步引擎、API、渲染、提醒、版本脚本）
npm test

# 桌面前端构建
cd desktop
npm run build

# Rust 桌面端测试
cd src-tauri
cargo test
```

最近一次验证记录：

- 插件测试：`npm test` 全部通过（测试数随开发增加，以命令输出为准；2026-12 优化后为 40 个）
- Rust 测试：`cargo test` 16 passed、1 ignored（需要真实 IMAP 测试邮箱）
- 桌面前端 Vite 构建通过
- macOS ARM64 Tauri 打包通过
- GitHub Actions Windows runner 构建通过，并执行 Windows 启动/旧数据迁移冒烟测试
- 浏览器实测深色模式下 Mermaid/SVG 白底、文字可见

### 回归测试要重点看什么

`test/render.test.js` 除了基础渲染，还固定了以下行为：

- Markdown 内联 SVG、SVG 围栏代码和 Mermaid 围栏能正确转成占位符，再渲染为图
- SVG 清理器会移除危险属性/脚本
- 标签扫描不把 SVG 内容或代码块里的 `#` 当标签
- 桌面端源码禁止使用 `window.confirm`
- 深色模式下图表块必须保持白色画布
- Mermaid 始终使用浅色主题
- 插件端 SVG 块必须占满可用宽度，不能再次塌缩为 0

修改这些相关逻辑后，务必跑 `npm test`。涉及真实布局或 Mermaid 渲染时，还应使用 `desktop/harness/` 在 Chrome 中确认。

## 4. 数据与同步位置

### DSH 插件

默认根目录：`$DSH_HOME`（未设置时为 `~/.dsh`）

```text
$DSH_HOME/storages/flomo/
├── notebooks.json
└── notebooks/
    └── <笔记本 id>/
        ├── state.json
        └── images/
```

邮箱账号密码保存在 DSH Credential 服务中，不写进 `state.json`。旧版单笔记本数据会自动迁移到 `notebooks/default/`。

### Quick Memo 桌面端

- macOS：`~/Library/Application Support/com.liusaipu.quickmemo/state.json`
- Windows：`%APPDATA%\com.liusaipu.quickmemo\state.json`
- 密码：macOS Keychain / Windows Credential Manager

### 邮箱同步

两台设备使用同一个邮箱和同一个同步文件夹，每个修订版本是一封邮件。合并规则是 `(updatedAt, deviceId)` 的 last-write-wins，删除使用墓碑标记。同步文件夹里的邮件是恢复来源，**不要手动删除或移动**。一个邮箱只能绑定一个笔记本。

- 两端本地 `state.json`（插件每个笔记本目录下）写入时都会先把旧文件轮转为 `state.json.bak` 再原子替换；启动读取失败会把坏文件隔离为 `state.json.corrupt-<ts>` 并尝试从 `.bak` 恢复，插件 `notebooks.json` 也有同样保护。
- 桌面端已实现与插件一致的增量同步（`lastUid`/`uidValidity`）、单调时间戳 `lastStamp`、重连同邮箱不清 `syncedRev`；并支持自动同步（启动 ~8s、每 120s 定时、本地修改后 3.5s 防抖、连接账号后 800ms 首次同步），手动/后台同步通过进程内锁互斥，完成后发 `notes-synced` 事件刷新 UI。IMAP 读超时 30s。
- 插件端手动「立即同步」会等本轮 `engine.run('manual')` 完成才返回结果（与桌面一致）。

## 5. 本地安装 / 更新

### DSH 插件

1. 打包：

   ```bash
   cd /Users/lobster/dsh-notes
   npm pack
   ```

2. 通过 DSH 的 **Plugins → Add plugin → Install a third-party plugin** 选择 tarball 路径，或使用插件管理工具安装。

3. 本机 profile 目前指向本地 tarball，例如：

   ```text
   ~/.dsh/profiles/desktop/package.json
   "dsh-quicknotes": "file:/Users/lobster/dsh-notes/dsh-quicknotes-1.6.8.tgz"
   ```

4. 安装后刷新 DSH 页面加载新的客户端 bundle。

**重要注意点**：插件管理器按版本判断是否已安装。如果修改了 tarball 内容但版本号没变，再安装同版本会被判为 `already-installed`，文件不会自动更新。正确做法是：

- 提升 patch 版本号后重新打包安装；或
- 先移除再安装（操作前确认不会误删笔记数据）。

我们上次就是因为同一版本改了 tarball，最后把插件版本从 1.6.7 升到 1.6.8 才让本机 profile 干净更新。安装后可以检查：

```bash
python3 -c "import json;print(json.load(open('/Users/lobster/.dsh/profiles/desktop/node_modules/dsh-quicknotes/package.json'))['version'])"
```

### Quick Memo 桌面端

本地构建：

```bash
cd /Users/lobster/dsh-notes/desktop
npm run tauri build -- --target aarch64-apple-darwin
```

产物：

- `desktop/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Quick Memo.app`
- `desktop/src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/Quick Memo_<version>_aarch64.dmg`

更新本机应用：退出旧应用，挂载 DMG，把 `Quick Memo.app` 复制到 `/Applications/Quick Memo.app`，再启动。命令示例：

```bash
DMG='/Users/lobster/dsh-notes/desktop/src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/Quick Memo_0.7.8_aarch64.dmg'
M='/tmp/qm-install'
hdiutil attach "$DMG" -nobrowse -mountpoint "$M"
ditto "$M/Quick Memo.app" '/Applications/Quick Memo.app'
hdiutil detach "$M"
open '/Applications/Quick Memo.app'
```

默认窗口大小为 **1024 × 768**，最小 **380 × 560**，窗口可缩放；页面内容最大宽度 1180px，窗口宽于该值时内容居中。

## 6. Windows 构建与发布流程

本机 macOS 交叉编译 Windows 安装包会失败，原因是缺少 `llvm-rc`。不要在本机硬试，使用 GitHub Actions：

```bash
cd /Users/lobster/dsh-notes
gh workflow run desktop.yml --ref main
gh run list --workflow desktop.yml --limit 1
gh run watch <run-id> --exit-status
```

工作流会构建：

- macOS 产物
- Windows NSIS 安装器
- Windows MSI 安装器
- Windows portable zip
- Windows 启动/旧数据迁移 smoke test

下载 Windows 安装包 artifact（名称通常是 `quick-memo-windows`），再创建 Release。之前下载大 artifact 偶尔需要重试或续传。

当前发布实践是桌面端和插件分开建 Release：

```bash
# 插件
gh release create v1.6.8 dsh-quicknotes-1.6.8.tgz \
  --title 'dsh-quicknotes 1.6.8' --notes '...'

# 桌面端
gh release create v0.7.8 \
  'desktop/src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/Quick Memo_0.7.8_aarch64.dmg' \
  /tmp/win/nsis/'Quick Memo_0.7.8_x64-setup.exe' \
  /tmp/win/msi/'Quick Memo_0.7.8_x64_en-US.msi' \
  --title 'Quick Memo 0.7.8' --notes '...'
```

注意：

- `.github/workflows/desktop.yml` 里的旧 `release` job（写死 0.7.0/1.6.2 且 prerelease）**已删除**，该 workflow 现在只负责构建产物和 Windows 冒烟、上传 artifact，Release 始终手动创建。
- `.github/workflows/test.yml` 是测试 CI：push 到 `main` 或 PR 时自动跑插件 `npm test`（Ubuntu）与桌面 `vite build` + `cargo test`（macOS/Windows）。
- 发新版本时，同步更新根 README、`.github/ISSUE_TEMPLATE` 中的版本号和下载链接。
- 版本号使用单源脚本同步，不要手改散落文件（桌面 `App.jsx` 的界面版本由 Vite `__APP_VERSION__` 从 `desktop/package.json` 注入）：

```bash
node scripts/bump-version.mjs plugin 1.6.9      # 同步 package.json、dsh.about.updatedAt、client FALLBACK_ABOUT
node scripts/bump-version.mjs desktop 0.7.9     # 同步 package.json、lock、Cargo.toml/lock、tauri.conf.json
```

  支持 `--dry-run` 预览；`market/index.json` 需要时再用 `scripts/make-market-index.mjs` 生成。
- 版本号也显示在界面标题旁（插件 `v1.6.8`、桌面端 `v0.7.8`），并可在 ⓘ「关于」里看到。插件版本号优先来自 Host 返回的 `package.json`，`client.js` 的 fallback 也要同步。

## 7. 已经修复过、不要回归的问题

### macOS 桌面端原生 `window.confirm` 不弹窗

macOS Tauri WebView 会直接忽略/返回 `false`，导致“删除笔记”“删除笔记本”等操作看起来没反应。桌面端不要使用原生 `confirm`，必须用应用内确认弹窗。插件端仍在 `client.js` 的删除笔记本处使用 `window.confirm`（浏览器环境下正常）；如果要做行为统一可以另外处理。

已有测试禁止 `desktop/src/App.jsx` 出现 `window.confirm`。

### 深色模式下的 SVG / Mermaid

图表作者通常按浅色画布绘制，深色模式下不能让容器变深色。两端现在都：

- 给图表块固定白色画布与 `color-scheme: light`
- Mermaid 一律使用浅色主题 `theme: 'default'`
- SVG/Mermaid 图块使用 `width: 100%`，避免 `width: fit-content` + 百分比 `max-width` 的循环依赖把宽度压成 0

相关规则和测试在 `test/render.test.js`。修改 CSS 或 Mermaid 初始化时不要破坏。

### 默认窗口与响应式

- 默认窗口：1024 × 768
- 最小：380 × 560
- 页面内容最大宽：1180px
- 窄屏使用 `clamp()` 过渡，避免在 720px 处内容突然缩窄

### 关于按钮与版本显示

桌面端“关于”按钮是纯图标（悬停显示版本），没有文字。标题旁直接显示版本号。

### 图片与同步限制

桌面端目前不显示/新增图片，但会保留从插件同步来的图片数据；插件支持图片上传、压缩和显示。改动同步协议时注意两端兼容。

## 8. 已知待整理事项

- 本机已合并的远程分支 `docs/readme-and-issue-templates` 可以删除（本轮未自动删除）；
- macOS App 未 Apple 证书签名/公证（`tauri.conf.json` 中 `signingIdentity: "-"`）、Windows 未代码签名，正式分发前需要处理；
- Windows 完整 UI 交互、凭据管理器和 IMAP 仍未在 Windows 实机人工逐项验证；
- 桌面端 UI 文案目前为中文（插件为中英双语）；桌面系统通知未接 `tauri-plugin-notification`（目前提示音 + 已授权时的 Web Notification）；
- `.tgz` 和 `desktop/harness/notes.json` 被 `.gitignore` 忽略。`notes.json` 是本地含真实笔记内容的测试夹具，不要提交。

## 9. 接手时优先做的检查

```bash
cd /Users/lobster/dsh-notes
git status -sb
git log -3 --oneline
npm test
cd desktop && npm run build
cd src-tauri && cargo test
```

如果只是改插件 UI，从 `client.js` 开始；如果改桌面端，从 `desktop/src/App.jsx` / `desktop/src/styles.css` 和 `desktop/src-tauri/src/` 开始。改动前建议先读根目录的 [README.md](README.md) 和本文件，避免重复踩版本、安装和深色模式渲染的坑。
