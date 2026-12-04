# 合并 XINGYU Components 到 XINGYU Web

- 日期：2026-12-04
- 状态：已合并进 `main`，无独立分支
- 目标：一个仓库、两个可拆开的项目

## 为什么这样合并

`xingyu-components` 原本是独立仓库（`zhangqiang8vipp/xingyu-components`），包含 26 个受校验的
文档组件、注册表、React 渲染器、图鉴、测试与文档。它和博客里的 `xingyu-block`（9 种旧组件）
是两套协议，之前各自维护。

本次合并不新建分支，也不新建第二个仓库，而是把组件库作为**自包含子项目**放进主仓库：

```text
site/
  packages/xingyu-components/   组件库（可整体搬走）
    src/core/                   协议、注册表、schema、能力清单
    src/react/                  26 个纯渲染组件（无 hooks、无副作用）
    src/styles.css              作用域样式，继承宿主令牌
    gallery/                    静态图鉴生成器
    tests/                      41 个库测试
    docs/ examples/ README.md   独立文档与示例
    package.json tsconfig.build.json
  features/document-blocks/     宿主适配层（唯一耦合点）
    xingyu-document.ts          围栏解析 + 单块包装
    XingyuDocumentView.tsx      渲染入口
    XingyuDocumentStyles.tsx    懒加载样式（"use client"）
    catalog.ts                  两套协议的 MCP 能力目录
```

“还是相当于两个项目”的边界是硬的：

- 组件库**不 import 任何应用代码**：没有 `@/`、没有数据库、没有鉴权、没有 `app/`。
- 应用侧只在 `features/document-blocks/` 里 import 组件的 `src/core` 与 `src/react`。
- 想拆回去时，把 `site/packages/xingyu-components/` 整个目录搬走即可，无需改动业务代码。

## 组件如何进入文章

博客阅读器现在支持两种围栏，互不干扰：

| 围栏语言 | 协议 | 组件数 | 说明 |
| --- | --- | --- | --- |
| `xingyu-block` | 单块 `{version,type,...}` | 9 | 原有协议，完全保持兼容 |
| `xingyu-document` | `{version:1,blocks:[{type,version,props,children}]}` | 26 | 本次合并的组件库 |

两者都遵循同一条信任边界：只渲染受信任组件，不接受脚本、事件处理器、自定义样式或自动网络请求；
校验失败时**保留原始代码块**，不会变成错误卡片，也不会执行内容。

```xingyu-document
{
  "version": 1,
  "blocks": [
    { "type": "hero", "version": 1, "props": { "title": "合并后的组件", "summary": "作者提供的说明。" } },
    { "type": "grid", "version": 1, "props": { "columns": 2 }, "children": [
      { "type": "metric", "version": 1, "props": { "label": "组件数", "value": "26" } },
      { "type": "callout", "version": 1, "props": { "title": "边界", "body": "只有受信任渲染器会运行。", "tone": "info" } }
    ] }
  ]
}
```

## 样式与体积预算

主样式表有 270 KB 的硬预算（`tests/rendered-html.test.mjs`）。组件库样式（约 17.9 KB）**不进入主包**，
而是像 KaTeX 一样单独成块：`XingyuDocumentStyles` 带 `"use client"` 并只在页面出现
`xingyu-document` 围栏时挂载。构建产物确认：

```text
index-*.css                     262,609 B   ← 预算内，未变化
XingyuDocumentStyles-*.css       17,925 B   ← 独立资源，按需加载
```

## 智能体可见性

`features/document-blocks/catalog.ts` 现在同时导出两套目录：

- `XINGYU_DOCUMENT_BLOCK_CATALOG`：9 种旧组件（手写元数据）。
- `XINGYU_DOCUMENT_COMPONENT_CATALOG`：26 种新组件，**由组件库自己的能力清单生成**，
  字段说明也从同一份 schema 推导。

因此往组件库加一个受信任组件，MCP 说明会自动跟着变，不会出现“文档与解析器不一致”。
`xingyuDocumentMcpInstructions()` 会注入到 `worker/blog-mcp.ts` 的服务器说明，以及
`create_draft` / `update_post` 的工具描述。

## 验证

```bash
cd site
npm run typecheck        # 应用 + 组件库源码一起过
npm run lint             # 0 error（7 个既有 warning）
npm run build            # 生产构建通过
npm run test:source      # 188/188
npm run test:components  # 组件库自己的 ci：typecheck + 图鉴构建 + 41/41
```

`npm run test:components` 和 `.github/workflows/ci.yml` 的 build job 都会执行组件库测试，
所以两个项目在同一个流水线里被同时验证。

## 已知边界

- 组件库仍声明 `private: true`，不发布到 npm。
- 图鉴（`gallery/`）保留为子项目内的静态生成器，尚未接入博客路由；需要时可在站点加页面。
- 组件库的 React 测试跑构建产物（`dist/`），应用侧直接吃源码，两种方式都已验证。
- 旧仓库 `zhangqiang8vipp/xingyu-components` 保持只读，可作为历史存档，后续以本仓库为准。
