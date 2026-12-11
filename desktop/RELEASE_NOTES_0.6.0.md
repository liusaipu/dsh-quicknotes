# Quick Memo 0.6.0 + DSH 插件 1.6.0

Markdown 中的 Mermaid 图表和 SVG 代码现在会在笔记里渲染显示，插件与桌面端语法一致。

## 下载

| 文件 | 用途 |
| --- | --- |
| [`Quick.Memo_0.6.0_aarch64.dmg`](https://github.com/liusaipu/dsh-quicknotes/releases/download/desktop-v0.6.0/Quick.Memo_0.6.0_aarch64.dmg) | macOS arm64，未签名 |
| [`quick-memo-windows-portable.zip`](https://github.com/liusaipu/dsh-quicknotes/releases/download/desktop-v0.6.0/quick-memo-windows-portable.zip) | Windows x64，解压即用 |
| [`Quick.Memo_0.6.0_x64-setup.exe`](https://github.com/liusaipu/dsh-quicknotes/releases/download/desktop-v0.6.0/Quick.Memo_0.6.0_x64-setup.exe) / [`.msi`](https://github.com/liusaipu/dsh-quicknotes/releases/download/desktop-v0.6.0/Quick.Memo_0.6.0_x64_en-US.msi) | Windows 安装版 |
| [`dsh-quicknotes-1.6.0.tgz`](https://github.com/liusaipu/dsh-quicknotes/releases/download/desktop-v0.6.0/dsh-quicknotes-1.6.0.tgz) | DSH 插件稳定版 |
| [`SHA256SUMS.txt`](https://github.com/liusaipu/dsh-quicknotes/releases/download/desktop-v0.6.0/SHA256SUMS.txt) | 校验 |

## 用法

````markdown
```mermaid
flowchart TD
  A[开始] --> B{选择}
  B -->|完成| C[结束]
```
````

也可直接粘贴 `<svg>...</svg>`，或用 `svg` 围栏代码。

> Mermaid runtime 随插件/应用本地分发，无需外网。SVG 会过滤脚本、事件属性和外部资源引用。

完整说明见 [desktop/README.md](https://github.com/liusaipu/dsh-quicknotes/blob/main/desktop/README.md)。桌面安装包未签名、未公证。
