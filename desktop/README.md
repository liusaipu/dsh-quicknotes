# Quick Memo Desktop · Tauri 2 + Rust

这是 `dsh-quicknotes` 项目的桌面客户端，产品名 **Quick Memo**。当前版本 **0.7.8**，是本地优先的桌面笔记应用，通过你自己的邮箱文件夹与 DSH 插件 `dsh-quicknotes` 共用同一套 `v:1` 同步协议互相同步。

## 下载

最新发布页：<https://github.com/liusaipu/dsh-quicknotes/releases>

当前正式版 [Quick Memo 0.7.8](https://github.com/liusaipu/dsh-quicknotes/releases/tag/v0.7.8)：

| 平台 | 文件 | 说明 |
| --- | --- | --- |
| macOS arm64 | [`Quick.Memo_0.7.8_aarch64.dmg`](https://github.com/liusaipu/dsh-quicknotes/releases/download/v0.7.8/Quick.Memo_0.7.8_aarch64.dmg) | Apple Silicon；ad-hoc 签名、未公证 |
| Windows x64 | [NSIS 安装器](https://github.com/liusaipu/dsh-quicknotes/releases/download/v0.7.8/Quick.Memo_0.7.8_x64-setup.exe) · [MSI](https://github.com/liusaipu/dsh-quicknotes/releases/download/v0.7.8/Quick.Memo_0.7.8_x64_en-US.msi) | 安装版；未签名 |
| Windows x64 | portable zip | 由 CI `quick-memo-windows-portable` artifact 构建 |

## 当前功能

- **本地笔记与多笔记本**：增删改、拷贝、按日期分组、全文搜索与 `#标签` 提取/筛选；最多 20 个笔记本，每个笔记本可绑定独立邮箱（一个邮箱只能绑定一个笔记本）；
- **主题**：跟随系统 / 浅色 / 深色；
- **Markdown 与图表**：marked + DOMPurify 渲染 Markdown、Mermaid 图表、原始/围栏 SVG；SVG/Mermaid 在深色模式下保持白色画布；
- **提醒**：首行 `!!YYYY-MM-DD HH:mm 说明` 设置提醒（拒绝 `2026-02-31`、`25:00` 等非法日期），提前 15 分钟在应用内弹横幅并播放提示音（已授予权限时也发系统通知），支持稍后提醒、忽略和隐藏提醒笔记；
- **邮箱同步**：
  - 自动同步：启动后自动同步、每 2 分钟定时同步、本地修改后 3.5 秒防抖同步、连接邮箱后首次自动同步；
  - 增量拉取：按 `lastUid` 增量拉取新邮件并校验 `UIDVALIDITY`（变化时自动重扫），单次上限 300 封，IMAP 读取超时 30 秒；
  - 手动同步：工具栏/设置里的「立即同步」按钮，待同步数量、上次同步时间与错误提示；
  - 合并规则：`(updatedAt, revBy)` last-write-wins（本机时间戳严格单调递增），删除使用墓碑，重连同邮箱不会重推全部笔记；
  - 密码保存在 macOS 钥匙串 / Windows Credential Manager，不写入笔记文件；同步在后台线程执行，手动与后台同步互斥不并发。
- **数据安全**：保存采用「旧文件轮转 `.bak` + 原子替换」，损坏的 `state.json` 自动隔离为 `.corrupt-*` 并从 `.bak` 恢复；全部失败时才以空库启动并从邮箱恢复。
- macOS 与 Windows 共用同一套前端与 Tauri 代码。

## 运行、测试与打包

```bash
cd desktop
npm ci
npm run tauri dev     # 开发模式
npm run build         # 仅构建前端
cd src-tauri
cargo test            # Rust 单元测试（另有 1 个需要真实 IMAP 邮箱的环境变量测试默认 ignore）
```

构建 macOS 安装包：

```bash
PATH="$HOME/.cargo/bin:$PATH" npm run tauri build
```

产物位于 `src-tauri/target/release/bundle/` 下（`.app` 与 `.dmg`）。

## Windows 与 CI

- `.github/workflows/test.yml`：每次 push 到 `main` 或 PR 时，运行插件测试（Ubuntu）以及桌面端 `npm run build` 和 `cargo test`（macOS、Windows）。
- `.github/workflows/desktop.yml`：**Desktop app** workflow，支持手动触发（`workflow_dispatch`）和 `desktop-v*` tag，构建 macOS `.app`/`.dmg`、Windows NSIS/MSI 安装器及 Windows portable zip，并执行 Windows 启动与旧数据迁移冒烟测试。产物上传为 workflow artifact，**GitHub Release 由手动创建**（仓库不含自动发布 job）。
- 本地 macOS 交叉编译 Windows 会因缺少 `llvm-rc` 失败，请使用 GitHub Actions。

## macOS 首次启动

未使用 Apple Developer 证书也未公证；首次打开如被拦截，到 **系统设置 → 隐私与安全性** 点击「仍要打开」即可。

## 数据位置

- macOS：`~/Library/Application Support/com.liusaipu.quickmemo/`
- Windows：`%APPDATA%\com.liusaipu.quickmemo\`

目录内 `state.json` 保存笔记本、笔记与同步游标；`state.json.bak` 是上一代自动备份，`.corrupt-*` 是自动隔离的损坏文件。密码在系统凭据管理器中。默认同步文件夹 `DSH Notes` 里的邮件是恢复来源，**请勿手动删除或移动**。

## 版本号维护

界面版本号由 `vite.config.js` 从 `desktop/package.json` 注入。升版本使用根目录脚本（自动同步 `package.json`、lockfile、`Cargo.toml`、`Cargo.lock`、`tauri.conf.json`）：

```bash
node scripts/bump-version.mjs desktop 0.7.9
```

## 代码结构

```text
desktop/
  src/
    App.jsx            React UI 与 Markdown/Mermaid/SVG 渲染
    reminders.js       提醒解析（与插件规则一致，可直接单测）
    styles.css         样式
  src-tauri/src/
    lib.rs             Tauri commands、自动同步调度
    store.rs           JSON 存储、LWW 合并、备份恢复、删除墓碑
    mime.rs            邮件构建/解析（与插件共享 test/fixtures 测试）
    sync.rs            IMAP 增量同步、超时、账号验证与密码库
```

## 已知限制

- 图片暂不显示、不支持新增；从插件同步来的图片原始 payload 会保留并在编辑笔记时随修订回传，不会丢失；
- 未做 Apple Developer 公证 / Windows Authenticode 签名；
- 桌面端 UI 文案目前为中文；Windows 完整 UI 交互、凭据管理器和 IMAP 尚未在 Windows 实机逐项人工验证（CI 已覆盖编译、单测与启动冒烟）。
