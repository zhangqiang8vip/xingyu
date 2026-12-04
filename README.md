# 星屿 XINGYU

一个仓库，两个可拆开的项目：

| 目录 | 项目 | 说明 |
| --- | --- | --- |
| [`site/`](site/) | XINGYU Web | 博客本体：Vinext + Cloudflare Workers、D1/R2、Markdown 阅读器、后台、MCP 写作接口 |
| [`site/packages/xingyu-components/`](site/packages/xingyu-components/) | XINGYU Components | AI 原生的受校验文档组件库：26 个组件、注册表、能力清单、图鉴与独立测试 |

`site/packages/xingyu-components/` 原本是独立仓库（`zhangqiang8vipp/xingyu-components`），
现已合并进本仓库。它保持自包含：不 import 任何应用代码，拥有自己的 `package.json`、
`tsconfig.build.json`、测试与图鉴，可以整体搬回独立仓库而不影响业务代码。
应用侧唯一耦合点是 [`site/features/document-blocks/`](site/features/document-blocks/)。
设计记录见 [docs/design/2026-12-04-xingyu-components-merge.md](docs/design/2026-12-04-xingyu-components-merge.md)。

## 快速开始

```bash
cd site
npm install
npm run dev          # http://127.0.0.1:3000
```

完整验证（含组件库）：

```bash
cd site
npm run ci           # lint → typecheck → build → 源码/集成/组件库测试
```

单独验证组件库：

```bash
cd site/packages/xingyu-components
npm run ci           # typecheck → 图鉴构建 → 41 个测试
```

## 文档

- [写作与组件指南](docs/guides/xingyu-writing-showcase.md)
- [文档组件 MCP 指南](docs/guides/ai-document-blocks-mcp.md)
- [组件库 README](site/packages/xingyu-components/README.md)
- [组件库架构](site/packages/xingyu-components/docs/architecture.md)
