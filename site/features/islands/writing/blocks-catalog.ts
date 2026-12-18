export type EditorBlockCategory = "typography" | "advanced" | "xingyu";

export type EditorBlockItem = {
  id: string;
  aliases: readonly string[];
  glyph: string;
  category: EditorBlockCategory;
  zhTitle: string;
  enTitle: string;
  zhDesc: string;
  enDesc: string;
  snippet: string;
};

export const EDITOR_BLOCKS: readonly EditorBlockItem[] = [
  {
    id: "h1",
    aliases: ["h1", "heading1", "title", "一级标题", "大标题"],
    glyph: "H1",
    category: "typography",
    zhTitle: "一级标题",
    enTitle: "Heading 1",
    zhDesc: "核心章节主标题",
    enDesc: "Primary section heading",
    snippet: "# 一级标题\n",
  },
  {
    id: "h2",
    aliases: ["h2", "heading2", "二级标题", "小标题"],
    glyph: "H2",
    category: "typography",
    zhTitle: "二级标题",
    enTitle: "Heading 2",
    zhDesc: "划分文章主体段落",
    enDesc: "Major section heading",
    snippet: "## 二级标题\n",
  },
  {
    id: "h3",
    aliases: ["h3", "heading3", "三级标题", "子标题"],
    glyph: "H3",
    category: "typography",
    zhTitle: "三级标题",
    enTitle: "Heading 3",
    zhDesc: "细分论点与条目",
    enDesc: "Sub-section heading",
    snippet: "### 三级标题\n",
  },
  {
    id: "todo",
    aliases: ["todo", "task", "check", "checklist", "待办", "任务", "清单"],
    glyph: "☑",
    category: "typography",
    zhTitle: "待办清单",
    enTitle: "Task list",
    zhDesc: "可勾选的行动与检查项",
    enDesc: "Interactive checklist items",
    snippet: "- [ ] 待推进事项\n- [x] 已完成事项",
  },
  {
    id: "bullet",
    aliases: ["list", "ul", "bullet", "无序列表", "列表"],
    glyph: "•",
    category: "typography",
    zhTitle: "无序列表",
    enTitle: "Bulleted list",
    zhDesc: "并列罗列核心要点",
    enDesc: "Simple bullet points",
    snippet: "- 核心要点一\n- 核心要点二",
  },
  {
    id: "ordered",
    aliases: ["ol", "num", "ordered", "编号列表", "有序列表", "步骤"],
    glyph: "1.",
    category: "typography",
    zhTitle: "编号列表",
    enTitle: "Numbered list",
    zhDesc: "按顺序阐述操作步骤",
    enDesc: "Sequential numbered steps",
    snippet: "1. 第一步说明\n2. 第二步说明",
  },
  {
    id: "quote",
    aliases: ["quote", "blockquote", "引用", "摘录"],
    glyph: "❞",
    category: "typography",
    zhTitle: "引用段落",
    enTitle: "Blockquote",
    zhDesc: "突出核心观点或原文摘录",
    enDesc: "Highlight a key quote",
    snippet: "> 在这里写下值得强调的核心观点或摘录。",
  },
  {
    id: "divider",
    aliases: ["hr", "line", "divider", "分割线"],
    glyph: "—",
    category: "typography",
    zhTitle: "章节分割线",
    enTitle: "Divider",
    zhDesc: "转换叙事节奏的视觉分隔",
    enDesc: "Visual horizontal rule",
    snippet: "\n---\n",
  },
  {
    id: "tip",
    aliases: ["tip", "callout", "note", "提示", "高亮", "卡片"],
    glyph: "✦",
    category: "advanced",
    zhTitle: "提示卡片",
    enTitle: "Tip callout",
    zhDesc: "高亮补充背景经验与技巧",
    enDesc: "Highlighted tip callout block",
    snippet: ":::tip[关键提示]\n在这里补充值得读者留意的实践经验或背景说明。\n:::",
  },
  {
    id: "warning",
    aliases: ["warn", "warning", "alert", "注意", "警告"],
    glyph: "!",
    category: "advanced",
    zhTitle: "注意事项卡",
    enTitle: "Warning callout",
    zhDesc: "醒目提示边界约束与风险",
    enDesc: "Caution or constraint block",
    snippet: ":::warning[注意事项]\n执行前请核对前置条件与数据备份状态。\n:::",
  },
  {
    id: "code",
    aliases: ["code", "ts", "js", "py", "代码", "代码块"],
    glyph: "</>",
    category: "advanced",
    zhTitle: "代码块",
    enTitle: "Code block",
    zhDesc: "支持多语言语法高亮与一键复制",
    enDesc: "Syntax-highlighted code fence",
    snippet: "```ts\nexport function summarize(items: string[]): string {\n  return items.filter(Boolean).join(\" · \");\n}\n```",
  },
  {
    id: "table",
    aliases: ["table", "grid", "表格", "数据表"],
    glyph: "▦",
    category: "advanced",
    zhTitle: "数据表格",
    enTitle: "Table",
    zhDesc: "结构化多维对比表格",
    enDesc: "Three-column Markdown table",
    snippet: "| 维度 | 方案 A | 方案 B |\n| :--- | :--- | :--- |\n| 响应延迟 | 12 ms | 45 ms |\n| 维护成本 | 低 | 中 |",
  },
  {
    id: "mermaid",
    aliases: ["mermaid", "flow", "diagram", "graph", "流程图", "架构图", "图表"],
    glyph: "◈",
    category: "advanced",
    zhTitle: "Mermaid 流程图",
    enTitle: "Mermaid diagram",
    zhDesc: "使用文本绘制架构图与时序图",
    enDesc: "Flowchart or sequence diagram",
    snippet: "```mermaid\nflowchart LR\n  A[\"灵感草稿\"] --> B[\"多端协同审阅\"]\n  B --> C[\"正式签发\"]\n```",
  },
  {
    id: "math",
    aliases: ["math", "katex", "latex", "formula", "公式", "数学"],
    glyph: "∑",
    category: "advanced",
    zhTitle: "数学公式",
    enTitle: "KaTeX math",
    zhDesc: "标准 LaTeX 块级公式排版",
    enDesc: "Display math equation",
    snippet: "$$\n\\mathcal{L}(\\theta) = \\frac{1}{N} \\sum_{i=1}^{N} \\ell(f_\\theta(x_i), y_i)\n$$",
  },
  {
    id: "metrics",
    aliases: ["metric", "kpi", "stats", "xingyu", "指标", "统计"],
    glyph: "▣",
    category: "xingyu",
    zhTitle: "统计指标卡",
    enTitle: "Metric grid",
    zhDesc: "星屿原生组件 · 关键指标看板",
    enDesc: "Native XINGYU metric cards",
    snippet: "```xingyu-block\n{\n  \"version\": 1,\n  \"type\": \"metric_grid\",\n  \"title\": \"核心运行指标\",\n  \"items\": [\n    { \"label\": \"首屏延迟\", \"value\": \"38 ms\", \"note\": \"边缘节点直出\" },\n    { \"label\": \"服务可用率\", \"value\": \"99.95%\", \"note\": \"近 30 日实测\" },\n    { \"label\": \"协同终端\", \"value\": \"4 端\", \"note\": \"增量实时同步\" }\n  ]\n}\n```",
  },
  {
    id: "status",
    aliases: ["status", "progress", "roadmap", "进度", "状态"],
    glyph: "◎",
    category: "xingyu",
    zhTitle: "进度状态卡",
    enTitle: "Status list",
    zhDesc: "星屿原生组件 · 里程碑进展清单",
    enDesc: "Native XINGYU milestone tracker",
    snippet: "```xingyu-block\n{\n  \"version\": 1,\n  \"type\": \"status_list\",\n  \"title\": \"阶段推进清单\",\n  \"items\": [\n    { \"title\": \"数据契约冻结\", \"status\": \"done\", \"detail\": \"已完成全量回归\" },\n    { \"title\": \"即时创作工作台\", \"status\": \"active\", \"detail\": \"支持斜杠命令与实时大纲\" },\n    { \"title\": \"多站点灰度签发\", \"status\": \"pending\", \"detail\": \"待终审确认\" }\n  ]\n}\n```",
  },
  {
    id: "vault",
    aliases: ["vault", "password", "secret", "e2ee", "sm2", "密码", "私密", "保险箱", "加密"],
    glyph: "🔐",
    category: "xingyu",
    zhTitle: "国密密码组件",
    enTitle: "SM2 Vault Card",
    zhDesc: "交互式零知识加密凭据卡 · SM2+SM4 可在公开/私密文档内嵌入",
    enDesc: "Interactive zero-knowledge credential vault (SM2 + SM4-CTR-SM3)",
    snippet: "",
  },
  {
    id: "scan-secrets",
    aliases: ["scan", "legacy", "secret", "migrate", "扫描", "老数据", "加固", "脱敏"],
    glyph: "🔎",
    category: "xingyu",
    zhTitle: "扫描敏感词转加密组件",
    enTitle: "Scan Legacy Secrets",
    zhDesc: "一键检测老文章中的密码、Token、连接串并转为加密组件",
    enDesc: "Detect plaintext passwords/tokens/URIs and convert to Vault cards",
    snippet: "",
  },
  {
    id: "timeline",
    aliases: ["timeline", "history", "chronology", "时间线", "历程"],
    glyph: "◷",
    category: "xingyu",
    zhTitle: "时间线组件",
    enTitle: "Timeline",
    zhDesc: "星屿原生组件 · 关键节点演进脉络",
    enDesc: "Native XINGYU event timeline",
    snippet: "```xingyu-block\n{\n  \"version\": 1,\n  \"type\": \"timeline\",\n  \"title\": \"演进时间线\",\n  \"items\": [\n    { \"label\": \"2026-12-10\", \"title\": \"引擎底座成型\", \"detail\": \"完成三路合并与多端协同协议\" },\n    { \"label\": \"2026-12-17\", \"title\": \"写作体验升级\", \"detail\": \"引入即时渲染与结构化交互区块\" }\n  ]\n}\n```",
  },
];

export type OutlineHeading = {
  level: 1 | 2 | 3;
  text: string;
  line: number;
};

/** 从 Markdown 源码提取 H1~H3 目录结构，自动跳过围栏代码块中的 `#` 注释。 */
export function extractOutline(markdown: string): OutlineHeading[] {
  const lines = markdown.split(/\r?\n/);
  const result: OutlineHeading[] = [];
  let fence = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const fenceMatch = /^(`{3,}|~{3,})/.exec(line.trim());
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!;
      if (!fence) fence = marker;
      else if (fence === marker) fence = "";
      continue;
    }
    if (fence) continue;

    const match = /^(#{1,3})\s+(.+?)\s*#*$/.exec(line);
    if (!match) continue;
    const rawText = match[2]!
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*_`~]/g, "")
      .trim();
    if (!rawText) continue;
    result.push({
      level: match[1]!.length as 1 | 2 | 3,
      text: rawText,
      line: i + 1,
    });
  }
  return result;
}
