# Quick Memo 0.6.2 + DSH 插件 1.6.1

这是 macOS 安装包修复版：Ad-hoc 签名会正确封装 App Bundle，下载后不再被 macOS 误报为「已损坏」。

## 下载

| 文件 | 用途 |
| --- | --- |
| [`Quick.Memo_0.6.2_aarch64.dmg`](https://github.com/liusaipu/dsh-quicknotes/releases/download/desktop-v0.6.2/Quick.Memo_0.6.2_aarch64.dmg) | macOS arm64 |
| [`quick-memo-windows-portable.zip`](https://github.com/liusaipu/dsh-quicknotes/releases/download/desktop-v0.6.2/quick-memo-windows-portable.zip) | Windows x64，免安装 |
| [`Quick.Memo_0.6.2_x64-setup.exe`](https://github.com/liusaipu/dsh-quicknotes/releases/download/desktop-v0.6.2/Quick.Memo_0.6.2_x64-setup.exe) / [`.msi`](https://github.com/liusaipu/dsh-quicknotes/releases/download/desktop-v0.6.2/Quick.Memo_0.6.2_x64_en-US.msi) | Windows 安装版 |
| [`dsh-quicknotes-1.6.1.tgz`](https://github.com/liusaipu/dsh-quicknotes/releases/download/desktop-v0.6.2/dsh-quicknotes-1.6.1.tgz) | DSH 插件 |
| [`SHA256SUMS.txt`](https://github.com/liusaipu/dsh-quicknotes/releases/download/desktop-v0.6.2/SHA256SUMS.txt) | 校验 |

## macOS 安装

1. 下载 DMG，拖入「应用程序」。
2. 首次打开若被拦截，进入「系统设置 → 隐私与安全性」，点击「仍要打开」。
3. 以后正常双击启动，不再反复提示。

应用仍未使用 Apple Developer 付费证书、未公证；这是预期行为。若仍提示「已损坏」，请确认使用的是 **0.6.2** DMG，并删除旧版后再安装。

## 其他

- 功能与 0.6.1 相同；插件仍是 1.6.1。
- Windows 安装包也包含在本次 Release 中。
