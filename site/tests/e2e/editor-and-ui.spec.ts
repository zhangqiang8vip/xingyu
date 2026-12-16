import { expect, test } from "@playwright/test";

test.describe("XINGYU Flagship Editor & Custom UI Components", () => {
  test("writing studio renders Vditor instant canvas, slash block palette, tag pills, outline, and live XINGYU blocks", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/studio?view=editor&doc=sea&space=journal&demo=1", { waitUntil: "networkidle" });

    // Zero browser-native <select> elements anywhere
    await expect(page.locator("select")).toHaveCount(0);

    // Vditor instant rendering surface loads cleanly
    const irSurface = page.locator(".vditor-ir pre.vditor-reset");
    await expect(irSurface).toBeVisible({ timeout: 15000 });
    await expect(irSurface).toContainText("今天的发现");

    // Live Document Outline rail automatically parses headings
    const outline = page.getByRole("complementary", { name: "章节大纲" });
    await expect(outline).toBeVisible();
    await expect(outline.getByRole("button", { name: /今天的发现/ })).toBeVisible();

    // Interactive TagPillsInput supports adding new #tag pills
    const tagInput = page.getByRole("textbox", { name: "文章标签" });
    await tagInput.fill("旗舰体验");
    await tagInput.press("Enter");
    await expect(page.locator(".ui-tag-chip", { hasText: "旗舰体验" })).toBeVisible();

    // Open Categorized Block Palette ("+ 插入内容块") and insert a native XINGYU Metric Grid block
    await page.getByRole("button", { name: /插入内容块/ }).click();
    const palette = page.getByRole("dialog", { name: "插入内容块" });
    await expect(palette).toBeVisible();
    await palette.getByRole("tab", { name: "星屿组件" }).click();
    await palette.getByRole("option", { name: /统计指标卡/ }).click();
    await expect(palette).toHaveCount(0);

    // Switch to Split view ("源码分屏") and verify MarkdownRenderer renders the native XINGYU Metric Grid card
    await page.getByRole("button", { name: "源码分屏" }).click();
    await expect(page.locator(".vditor-sv")).toBeVisible({ timeout: 10000 });
    await expect(page.locator(".wr-preview-pane")).toContainText("核心运行指标");
    await expect(page.locator(".wr-preview-pane")).toContainText("首屏延迟");

    // Save updated revision and verify synced status badge increments
    await page.getByRole("button", { name: "保存" }).click();
    await expect(page.locator(".wr-status-pill.is-saved")).toContainText("已同步 · v2");

    expect(errors).toEqual([]);
  });

  test("library grid view and custom SelectMenu popovers work across Studio with zero native selects", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    // Library master-detail explorer + list <-> card grid view toggle + in-Studio Quick Reader TOC
    await page.goto("/studio?view=library&demo=1", { waitUntil: "networkidle" });
    await expect(page.locator("select")).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "空间目录" })).toBeVisible();
    await page.locator(".wr-doc-row").first().getByRole("button", { name: "阅读" }).click();
    const readerModal = page.locator("dialog.cmd-reader[open]");
    await expect(readerModal).toBeVisible();
    await expect(readerModal.getByRole("complementary", { name: "章节目录" })).toBeVisible();
    await readerModal.getByRole("button", { name: "关闭" }).click();

    await page.getByRole("button", { name: "卡片视图" }).click();
    await expect(page.locator(".wr-doc-card").first()).toBeVisible();

    // Ask AI custom SelectMenu pill opens floating listbox & commits selection
    await page.goto("/studio?view=ask&demo=1", { waitUntil: "networkidle" });
    await expect(page.locator("select")).toHaveCount(0);
    const scopeCombo = page.getByRole("combobox", { name: "检索范围" });
    await expect(scopeCombo).toContainText("全部可读空间");
    await scopeCombo.click();
    const listbox = page.getByRole("listbox", { name: "检索范围" });
    await expect(listbox).toBeVisible();
    await listbox.getByRole("option", { name: "海边手记" }).click();
    await expect(scopeCombo).toContainText("海边手记");

    // Public blog reader renders magazine header metadata and tags
    await page.goto("/studio/blog?demo=1#read/the-last-boat", { waitUntil: "networkidle" });
    const pubReader = page.locator("dialog.is-reader[open]");
    await expect(pubReader).toBeVisible();
    await expect(pubReader.locator(".rd-eyebrow")).toContainText("分钟阅读");
    await expect(pubReader.locator(".rd-tag")).toContainText("#日记");

    expect(errors).toEqual([]);
  });
});
