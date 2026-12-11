# dsh-quicknotes 1.6.1

- 修复 Mermaid 时序图/流程图样式：保留 SVG 内部 `url(#...)` 引用，箭头、marker、主题和文字样式正常显示；
- Mermaid init 配置（如字体大小和 themeVariables）继续生效；
- 原始 SVG 的安全过滤不变；无数据格式变更。

安装：`dsh plugin --profile web add github:liusaipu/dsh-quicknotes#v1.6.1`
