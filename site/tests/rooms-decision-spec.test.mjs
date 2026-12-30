import assert from "node:assert/strict";
import test from "node:test";
import { extractDecisionSpec } from "../features/islands/rooms/protocol.ts";

test("extracts structured JSON multi-question spec including multi_select and recommended", () => {
  const raw = [
    "Architecture checkpoint:",
    "```json",
    JSON.stringify({
      questions: [
        {
          question: "Which caching backend should we use?",
          options: [
            { title: "Redis cluster", summary: "Shared low latency", recommended: true },
            { title: "In-memory LRU", summary: "Zero external deps" },
          ],
        },
        {
          question: "Select safety checks to enable (multi-select)",
          multi_select: true,
          options: ["Schema validation (Recommended)", "Rate limiting", "Audit log"],
        },
      ],
    }),
    "```",
  ].join("\n");

  const spec = extractDecisionSpec(raw, "en");
  assert.equal(spec.questions.length, 2);
  assert.equal(spec.questions[0].prompt, "Which caching backend should we use?");
  assert.equal(spec.questions[0].multiSelect, false);
  assert.equal(spec.questions[0].options.length, 2);
  assert.equal(spec.questions[0].options[0].recommended, true);
  assert.equal(spec.questions[1].multiSelect, true);
  assert.equal(spec.questions[1].options.length, 3);
  assert.equal(spec.questions[1].options[0].title, "Schema validation");
  assert.equal(spec.questions[1].options[0].recommended, true);
});

test("extracts Markdown ### 问题 1 / ### 问题 2 sections into stepped questions", () => {
  const raw = `
### 问题 1：状态判定以哪路数据为准？
- **方案 A（推荐）**：以实时心跳为主 —— 与历史消息解耦
- **方案 B**：保留历史消息回落 —— 兼容旧离线端

### 问题 2：部署策略如何执行？（可多选）
- A. 先推 dev 环境验证 — 低风险
- B. 同步更新本地 relay daemon
`;

  const spec = extractDecisionSpec(raw, "zh");
  assert.equal(spec.questions.length, 2);
  assert.equal(spec.questions[0].prompt, "状态判定以哪路数据为准？");
  assert.equal(spec.questions[0].options.length, 2);
  assert.equal(spec.questions[0].options[0].title, "方案 A");
  assert.equal(spec.questions[0].options[0].recommended, true);
  assert.equal(spec.questions[1].multiSelect, true);
  assert.equal(spec.questions[1].options.length, 2);
  assert.equal(spec.questions[1].options[0].shortKey, "A");
  assert.equal(spec.questions[1].options[1].title, "同步更新本地 relay daemon");
});

test("extracts numbered open questions without splitting single-question numbered options", () => {
  const multiRaw = `
请先确认下面三件事再继续编码：
1. 是否保留旧版 v1 路由？
2. 是否需要同步迁移数据库索引？
3. 超时时间按 120s 还是 180s？
`;
  const multiSpec = extractDecisionSpec(multiRaw, "zh");
  assert.equal(multiSpec.questions.length, 3);
  assert.ok(multiSpec.questions.every(q => q.options.length >= 2));

  const singleWithNumberedOpts = `
请拍板发布策略：
1. 方案 A（推荐）：灰度 10% 观察 1 小时
2. 方案 B：全量直发
`;
  const singleSpec = extractDecisionSpec(singleWithNumberedOpts, "zh");
  assert.equal(singleSpec.questions.length, 1);
  assert.equal(singleSpec.options.length, 2);
  assert.equal(singleSpec.options[0].recommended, true);
});
