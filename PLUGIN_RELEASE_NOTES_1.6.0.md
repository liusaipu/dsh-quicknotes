# dsh-quicknotes 1.6.0

- Markdown Mermaid 围栏代码现在渲染为图表；
- 支持原始 SVG，以及 `svg` / `xml` 围栏里的 SVG；
- Mermaid runtime 随插件本地分发，离线可用；SVG 会过滤脚本、事件属性和外部资源引用；
- 不改笔记格式，已有笔记照常显示；桌面端同步支持相同语法。

示例：

````markdown
```mermaid
flowchart TD
  A[开始] --> B{选择}
  B -->|完成| C[结束]
```

也可以直接粘贴 `<svg>...</svg>`，或使用 ` ```svg ` 围栏代码。
````

安装：`dsh plugin --profile web add github:liusaipu/dsh-quicknotes#v1.6.0`
