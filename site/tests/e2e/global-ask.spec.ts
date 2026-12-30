import { expect, test } from "@playwright/test";

test.describe("XINGYU Global Floating Ask AI — 3-Tier Context Cascade & Isolation", () => {
  test("mounts on Landing & Collaboration Rooms, avoids bottom bar, supports edge docking, and stays non-modal", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", err => errors.push(err.message));

    // 1. Landing page: floating launcher present, non-modal open via click or Ctrl+.
    await page.goto("/", { waitUntil: "networkidle" });
    const launcher = page.getByTestId("global-ask-launcher");
    await expect(launcher).toBeVisible();
    const box = await launcher.boundingBox();
    expect(box?.width).toBeLessThanOrEqual(48);
    expect(box?.height).toBeLessThanOrEqual(48);

    // Toggle edge half-hide docking ("贴边半隐")
    await launcher.getByRole("button", { name: "贴边半隐" }).click({ force: true });
    await expect(launcher).toHaveClass(/is-docked/);

    // Open via keyboard shortcut Ctrl+. and verify body scroll is NOT locked (non-modal)
    await page.keyboard.press("Control+.");
    const panel = page.getByTestId("global-ask-panel");
    await expect(panel).toBeVisible();
    const bodyOverflow = await page.evaluate(() => getComputedStyle(document.body).overflow);
    expect(bodyOverflow).not.toBe("hidden");

    // Close via Escape
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);

    // 2. Multi-endpoint Collaboration (/studio?view=rooms&demo=1): bottom clearance >= 80px & perceives @agent
    await page.goto("/studio?view=rooms&demo=1", { waitUntil: "networkidle" });
    await page.evaluate(() => localStorage.removeItem("xingyu-global-ask-orb-v1"));
    await page.reload({ waitUntil: "networkidle" });

    const roomLauncher = page.getByTestId("global-ask-launcher");
    await expect(roomLauncher).toBeVisible();
    const bottomGap = await roomLauncher.evaluate(el => window.innerHeight - el.getBoundingClientRect().bottom);
    expect(bottomGap).toBeGreaterThanOrEqual(80);

    await roomLauncher.locator(".ga-orb-btn").click();
    await expect(page.getByTestId("global-ask-focus-badge")).toContainText("@");

    expect(errors).toEqual([]);
  });

  test("enforces 3-tier priority order (current draft -> same space -> cross space) and '仅当前页' lock", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", err => errors.push(err.message));

    await page.goto("/studio?view=editor&doc=sea&space=journal&demo=1", { waitUntil: "networkidle" });
    await expect(page.locator(".vditor-ir pre.vditor-reset")).toBeVisible({ timeout: 15000 });

    // Open floating ask panel
    await page.getByTestId("global-ask-launcher").locator(".ga-orb-btn").click();
    const panel = page.getByTestId("global-ask-panel");
    await expect(panel).toBeVisible();
    await expect(page.getByTestId("global-ask-focus-badge")).toContainText("退潮以后，去捡一片海");

    // Query spanning Tier 0 (current doc: 蓝玻璃/灯塔), Tier 1 (same space 'journal': 码头钟慢七分钟), Tier 2 (cross space 'studio': 二手书自行车)
    const input = panel.getByRole("textbox", { name: "输入问题" });
    await input.fill("蓝玻璃灯塔、码头慢七分钟的钟与二手书自行车分别是什么？");
    await input.press("Enter");

    const citations = panel.locator(".ga-cit-card");
    await expect(citations).toHaveCount(3);
    await expect(citations.nth(0).locator(".ga-tier-pill")).toHaveAttribute("data-tier", "current");
    await expect(citations.nth(0)).toContainText("退潮以后，去捡一片海");
    await expect(citations.nth(1).locator(".ga-tier-pill")).toHaveAttribute("data-tier", "space");
    await expect(citations.nth(1)).toContainText("同空间 · 海边手记");
    await expect(citations.nth(1)).toContainText("等最后一班渡船");
    await expect(citations.nth(2).locator(".ga-tier-pill")).toHaveAttribute("data-tier", "global");
    await expect(citations.nth(2)).toContainText("跨空间 · 设计笔记");
    await expect(citations.nth(2)).toContainText("页边的空白留给谁");
    await expect(panel.locator(".ga-msg.is-assistant").first()).not.toContainText("*(");

    // Lock to "仅当前页" and verify sibling/cross-space documents are excluded
    await panel.getByRole("button", { name: "仅当前页" }).click();
    await input.fill("码头卖橘子的阿姨和二手书自行车");
    await input.press("Enter");

    const lastTurn = panel.locator(".ga-msg.is-assistant").last();
    await expect(lastTurn).not.toContainText("页边的空白留给谁");
    await expect(lastTurn).not.toContainText("等最后一班渡船");

    expect(errors).toEqual([]);
  });

  test("portals inside top-layer ArticleReader <dialog>, supports text-selection ask pill, and isolates public blog from private drafts", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", err => errors.push(err.message));

    await page.goto("/studio/blog#read/the-last-boat", { waitUntil: "networkidle" });
    const readerDialog = page.locator("dialog.is-reader[open]");
    await expect(readerDialog).toBeVisible();
    await expect(readerDialog.locator(".rd-prose")).toContainText("码头的钟慢了七分钟");

    // Verify floating launcher is portaled inside the active modal <dialog> so it is never inert
    await expect(readerDialog.getByTestId("global-ask-launcher")).toBeVisible();

    // Programmatically select prose text inside the article and trigger mouseup to surface Selection Quick-Ask Pill
    await page.evaluate(() => {
      const p = document.querySelector("dialog.is-reader[open] .rd-prose p");
      if (!p || !p.firstChild) throw new Error("Article paragraph missing");
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      p.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });

    const selectionPill = readerDialog.getByTestId("global-ask-selection-pill");
    await expect(selectionPill).toBeVisible();
    await selectionPill.getByRole("button", { name: "问星屿 AI" }).click();

    const panel = readerDialog.getByTestId("global-ask-panel");
    await expect(panel).toBeVisible();
    await expect(panel.locator(".ga-pinned-selection")).toContainText("码头的钟慢了七分钟");

    // Clear pinned selection and test strict isolation: asking for private Studio drafts ("蓝玻璃灯塔 / 二手书自行车") must return 0 private leaks
    await panel.getByRole("button", { name: "移除划选引用" }).click();
    const input = panel.getByRole("textbox", { name: "输入问题" });
    await input.fill("蓝玻璃白灯塔与二手书自行车");
    await input.press("Enter");

    const reply = panel.locator(".ga-msg.is-assistant").last();
    await expect(reply).toContainText("暂未找到直接匹配的依据");
    await expect(reply).not.toContainText("退潮以后，去捡一片海");
    await expect(reply).not.toContainText("页边的空白留给谁");

    // Pressing Escape closes ONLY the floating ask panel while keeping ArticleReader <dialog> open
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(readerDialog).toBeVisible();

    expect(errors).toEqual([]);
  });
});
