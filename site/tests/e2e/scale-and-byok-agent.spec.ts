import { expect, test } from "@playwright/test";

test.describe("XINGYU Extreme Scale Resilience & Browser-Direct BYOK Web Agent", () => {
  test("handles 1,500 documents via virtual scrolling, 6-level breadcrumbs, 15 subspaces, +N tags, 45-line code sandbox & 30-heading Craft Minimap with zero overflow", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", err => errors.push(err.message));

    await page.goto("/studio?view=library&demo=1", { waitUntil: "networkidle" });

    // Seed extreme dataset in demo localStorage: 6-level deep hierarchy, 15 child subspaces, 1,500 docs, 240-char unbroken title, 18 tags, 30 headings, 45-line code block
    await page.evaluate(() => {
      const spaces = [
        { id: "sp-l1", workspace_id: "demo", name: "一级研发总空间", description: "顶层空间" },
        { id: "sp-l2", workspace_id: "demo", name: "二级分布式引擎部", description: "", parent_space_id: "sp-l1" },
        { id: "sp-l3", workspace_id: "demo", name: "三级存储内核组", description: "", parent_space_id: "sp-l2" },
        { id: "sp-l4", workspace_id: "demo", name: "四级索引优化专项", description: "", parent_space_id: "sp-l3" },
        { id: "sp-l5", workspace_id: "demo", name: "五级向量量化实验室", description: "", parent_space_id: "sp-l4" },
        {
          id: "sp-l6",
          workspace_id: "demo",
          name: "六级万级压测归档空间_" + "超长空间名称防爆框验证".repeat(4),
          description: "这是一段非常长的空间简介说明文字，用于验证多行自动截断与原地展开交互体验。".repeat(6),
          parent_space_id: "sp-l5",
        },
      ];

      for (let i = 1; i <= 15; i++) {
        spaces.push({
          id: `sp-sub-${i}`,
          workspace_id: "demo",
          name: `子模块目录_${String(i).padStart(2, "0")}_核心架构设计规范`,
          description: `第 ${i} 号子空间模块`,
          parent_space_id: "sp-l6",
        });
      }

      const thirtyHeadings = Array.from({ length: 30 }, (_, idx) => `## 第 ${idx + 1} 章 系统高并发架构细节与边界推导\n章节正文段落 ${idx + 1}。`).join("\n\n");
      const fortyFiveLineCode = "```ts\n" + Array.from({ length: 45 }, (_, idx) => `export const metricLine_${idx + 1} = "scale_guard_${idx + 1}";`).join("\n") + "\n```";

      const documents = Array.from({ length: 1500 }, (_, idx) => ({
        id: `doc-scale-${idx + 1}`,
        space_id: "sp-l6",
        slug: `long-slug-identifier-${idx + 1}-${"segment".repeat(8)}`,
        head_version: (idx % 12) + 1,
        head_version_id: `ver-${idx + 1}`,
        updated_at: new Date(Date.now() - idx * 60000).toISOString(),
        title:
          idx === 0
            ? `极限压测首篇_${"无空格超长连续标识符ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".repeat(3)}_终章`
            : `大规模工程归档文稿 #${idx + 1} · 多端协同与知识索引基准报告`,
        summary: `第 ${idx + 1} 篇压测文档摘要：覆盖标题截断、标签折叠与虚拟窗口滚动性能。`,
        tags:
          idx === 0
            ? Array.from({ length: 18 }, (__, tIdx) => `标签${tIdx + 1}`)
            : ["架构", "压测", "虚拟滚动", "防溢出"],
        content_markdown: idx === 0 ? `${thirtyHeadings}\n\n${fortyFiveLineCode}` : `# 文档 ${idx + 1}\n正文内容。`,
      }));

      localStorage.setItem(
        "xingyu-studio-writing-v1",
        JSON.stringify({
          spaces,
          documents,
          links: [],
          posts: [],
          revisions: { "doc-scale-1": [{ version: 1, title: documents[0].title, created_at: documents[0].updated_at, content: documents[0].content_markdown }] },
        }),
      );
    });

    await page.goto("/studio?view=library&space=sp-l6&demo=1", { waitUntil: "networkidle" });

    // 1. Zero horizontal page overflow even with 240-char unbroken strings
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(hasHorizontalOverflow).toBe(false);

    // 2. 6-level breadcrumb collapses middle ancestors behind ••• button
    const crumbNav = page.getByRole("navigation", { name: "空间层级路径" });
    await expect(crumbNav).toBeVisible();
    const dotsBtn = crumbNav.getByRole("button", { name: /展开中间/ });
    await expect(dotsBtn).toBeVisible();
    await dotsBtn.click();
    await expect(page.locator(".ok-crumb-menu-item", { hasText: "三级存储内核组" })).toBeVisible();
    await page.mouse.click(10, 10);

    // 3. 15 subspaces capped at 6 with "展开其余 9 个子空间" disclosure button
    await expect(page.locator(".wr-folder-tile")).toHaveCount(6);
    await expect(page.getByRole("button", { name: /展开其余 9 个子空间/ })).toBeVisible();

    // 4. 1,500 documents virtualized (< 35 mounted rows in DOM!) + counter shows 1,500 + +16 tags pill
    await expect(page.getByTestId("library-virtual-counter")).toContainText("1,500");
    const mountedRows = await page.locator(".wr-doc-row").count();
    expect(mountedRows).toBeGreaterThan(3);
    expect(mountedRows).toBeLessThan(35);
    await expect(page.locator(".ok-tag-more").first()).toHaveText("+16");

    // Switch to Linear-style Compact single-row density
    await page.getByRole("button", { name: "紧凑视图" }).click();
    await expect(page.locator(".wr-doc-row.is-compact-row").first()).toBeVisible();

    // 5. Open StudioReader on doc-scale-1: verify 30-heading Craft Minimap defaults to unpinned scale rail & 45-line code block is collapsed
    await page.locator(".wr-doc-row").first().getByRole("button", { name: "阅读" }).click();
    const readerModal = page.locator("dialog.cmd-reader[open]");
    await expect(readerModal).toBeVisible();

    const minimap = readerModal.getByTestId("minimap-outline");
    await expect(minimap).toBeVisible();
    await expect(minimap).not.toHaveClass(/is-pinned/);

    const expandCodeBtn = readerModal.getByRole("button", { name: "展开全部 45 行代码 ⌄" });
    await expect(expandCodeBtn).toBeVisible();
    await expandCodeBtn.click();
    await expect(readerModal.getByRole("button", { name: "收起长代码 ⌃" })).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("executes Browser-Direct BYOK Web Agent ReAct loop with zero server relay, live editor write + 1-click Undo, and inline approval card for new document creation", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", err => errors.push(err.message));

    let serverAskRelayCount = 0;
    let directBrowserLlmCalls = 0;

    await page.route("**/api/engine/api/v1/chat/**", async route => {
      serverAskRelayCount++;
      await route.abort();
    });

    // Mock user's direct LLM endpoint (e.g. OpenRouter / OpenAI-compatible) directly in browser network layer
    await page.route("https://mock-byok-llm.local/v1/chat/completions", async route => {
      directBrowserLlmCalls++;
      const reqHeaders = route.request().headers();
      expect(reqHeaders["authorization"]).toBe("Bearer sk-browser-direct-local-only");

      const body = JSON.parse(route.request().postData() || "{}") as {
        messages: Array<{ role: string; content?: string }>;
      };
      const lastMsg = body.messages[body.messages.length - 1]!;

      // Connection test ping
      if (lastMsg.content === "Reply with OK only.") {
        const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: "OK" } }] })}\n\ndata: [DONE]\n\n`;
        await route.fulfill({ status: 200, contentType: "text/event-stream", body: sse });
        return;
      }

      // Scenario A: Live editor write -> tool call on round 1, summary on round 2
      if (lastMsg.role === "user" && lastMsg.content?.includes("续写一节海港观察总结")) {
        const tcChunk = {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_live_edit_1",
                    function: {
                      name: "editor_write_content",
                      arguments: JSON.stringify({
                        operation: "append",
                        content_markdown: "## 海港观察总结\n\n潮水退去后，防波堤北侧重新恢复通行。",
                        summary_note: "续写海港观察总结章节",
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
        const sse = `data: ${JSON.stringify(tcChunk)}\n\ndata: [DONE]\n\n`;
        await route.fulfill({ status: 200, contentType: "text/event-stream", body: sse });
        return;
      }

      // Scenario B: Cross-document creation -> triggers inline preview confirmation card
      if (lastMsg.role === "user" && lastMsg.content?.includes("新建一篇《冬季潮汐备忘录》")) {
        const tcChunk = {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_create_doc_1",
                    function: {
                      name: "create_document",
                      arguments: JSON.stringify({
                        space_id: "journal",
                        title: "冬季潮汐备忘录",
                        summary: "北风七级蓝灯信号速查",
                        tags: ["潮汐", "速查"],
                        content_markdown: "# 冬季潮汐备忘录\n\n北风达到七级时注意港口西侧双闪蓝灯。",
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
        const sse = `data: ${JSON.stringify(tcChunk)}\n\ndata: [DONE]\n\n`;
        await route.fulfill({ status: 200, contentType: "text/event-stream", body: sse });
        return;
      }

      // Follow-up turn after tool execution
      const doneSse = `data: ${JSON.stringify({ choices: [{ delta: { content: "已完成你的指令并同步工作区状态。" } }] })}\n\ndata: [DONE]\n\n`;
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: doneSse });
    });

    await page.goto("/studio?view=editor&doc=sea&space=journal&demo=1", { waitUntil: "networkidle" });
    const irSurface = page.locator(".vditor-ir pre.vditor-reset");
    await expect(irSurface).toBeVisible({ timeout: 15000 });

    // Open floating assistant and configure Browser-Direct BYOK key locally
    await page.getByTestId("global-ask-launcher").locator(".ga-orb-btn").click();
    const panel = page.getByTestId("global-ask-panel");
    await expect(panel).toBeVisible();

    await panel.getByTestId("byok-status-pill").click();
    const settingsPane = panel.getByTestId("byok-settings-pane");
    await expect(settingsPane).toBeVisible();
    const settingsNeedsScroll = await settingsPane.evaluate(el => el.scrollHeight > el.clientHeight + 2);
    expect(settingsNeedsScroll).toBe(false);

    await settingsPane.getByLabel("模型接口地址 (Base URL)").fill("https://mock-byok-llm.local/v1");
    await settingsPane.getByLabel("模型名称 (Model)").fill("gpt-4o-direct");
    await settingsPane.getByLabel(/本机 API Key/).fill("sk-browser-direct-local-only");

    // Run 1-click direct connection & CORS test
    await settingsPane.getByRole("button", { name: /直连测速/ }).click();
    await expect(settingsPane.locator(".ga-test-feedback.is-ok")).toContainText("浏览器直连成功");

    await settingsPane.getByRole("button", { name: "保存并启用" }).click();
    await expect(panel.getByTestId("byok-status-pill")).toContainText("gpt-4o-direct");

    // Scenario A: Live Editor Co-Authoring + 1-Click Undo
    const input = panel.getByRole("textbox", { name: "输入问题" });
    await input.fill("请在当前文末续写一节海港观察总结");
    await input.press("Enter");

    await expect(irSurface).toContainText("海港观察总结");
    const editStep = panel.getByTestId("agent-step-editor_write_content");
    await expect(editStep).toBeVisible();
    const undoBtn = editStep.getByRole("button", { name: "↩ 撤回修改" });
    await expect(undoBtn).toBeVisible();

    // Click Undo and verify Vditor immediately reverts to original draft!
    await undoBtn.click();
    await expect(irSurface).not.toContainText("海港观察总结");
    await expect(editStep.getByRole("button", { name: "已撤回" })).toBeDisabled();

    // Scenario B: Cross-Document Creation pauses for Inline Preview Confirmation Card ("预览确认" mode)
    await input.fill("帮我在当前空间新建一篇《冬季潮汐备忘录》");
    await input.press("Enter");

    const confirmCard = panel.getByTestId("agent-confirm-card");
    await expect(confirmCard).toBeVisible();
    await expect(confirmCard).toContainText("新建文档 · 冬季潮汐备忘录");
    await expect(confirmCard).toContainText("北风达到七级时注意港口西侧双闪蓝灯");

    // Approve inline confirmation card
    await confirmCard.getByRole("button", { name: "确认执行" }).click();

    const createStep = panel.getByTestId("agent-step-create_document");
    const openNewDocLink = createStep.getByRole("link", { name: /打开新文档/ });
    await expect(openNewDocLink).toBeVisible();

    // Verify requests went strictly from browser directly to LLM with ZERO server chat relay
    expect(directBrowserLlmCalls).toBeGreaterThanOrEqual(4);
    expect(serverAskRelayCount).toBe(0);
    expect(errors).toEqual([]);
  });
});
