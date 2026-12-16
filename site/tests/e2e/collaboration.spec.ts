import { expect, test } from "@playwright/test";

test.describe("XINGYU Landing & Multi-Device Collaboration", () => {
  test("landing page uses unified 多端协作 naming with zero console errors", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page).toHaveTitle(/多端协作/);
    await expect(page.locator("body")).not.toContainText("多 Agent 作战工作室");
    await expect(page.locator("body")).not.toContainText("作战室");

    // Feature accordion interaction
    const featureBtn = page.getByRole("button", { name: /多端协作与文件防冲突/ });
    await expect(featureBtn).toBeVisible();
    await featureBtn.click();

    // Language toggle EN <-> 中文
    await page.getByRole("button", { name: /切换到英文|Switch to Chinese/ }).click();
    await expect(page.getByRole("link", { name: /Open Studio/ }).first()).toBeVisible();
    await page.getByRole("button", { name: /Switch to Chinese|切换到英文/ }).click();
    await expect(page.getByRole("link", { name: /进入工作台/ }).first()).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("collaboration workspace supports calm review, workstation dock, decision confirm, and file locks", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/studio?demo=1&view=rooms", { waitUntil: "networkidle" });

    // 1. Clean breadcrumb, zero demo badges, & NO unsolicited auto-popping modal on load
    await expect(page.locator(".st-crumb")).toHaveText("多端协作");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("多 Agent 作战工作室");
    await expect(page.locator("body")).not.toContainText("文件租约硬锁");
    await expect(page.locator("body")).not.toContainText("待拍板");
    await expect(page.locator("body")).not.toContainText("体验模式");
    await expect(page.locator("body")).not.toContainText("本机体验");

    // 2. Online workstation dock is visible and clean
    await expect(page.getByRole("region", { name: "在线工作站" })).toBeVisible();

    // 3. Calm Attention Strip -> open Decision Drawer -> quick-pick & confirm
    const attention = page.getByRole("region", { name: "待确认提醒" });
    await expect(attention).toBeVisible();
    await attention.getByRole("button", { name: "查看方案并确认" }).click();
    const drawer = page.locator("dialog[open]");
    await expect(drawer).toBeVisible();
    await drawer.getByRole("button", { name: "方案 A" }).click();
    await drawer.getByRole("button", { name: "确认并继续" }).click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(attention).toHaveCount(0);

    // 4. File lock acquire & collapsible guardrail rail
    const inspector = page.getByRole("complementary", { name: "协作护栏" });
    await expect(inspector).toBeVisible();
    await inspector.getByRole("button", { name: "+ 锁定" }).click();
    await inspector.getByPlaceholder(/文件路径或 glob/).fill("site/features/islands/rooms/index.tsx");
    await inspector.getByRole("button", { name: "加锁 30 分钟" }).click();
    await expect(inspector).toContainText("site/features/islands/rooms/index.tsx");

    await page.getByRole("button", { name: "隐藏护栏" }).click();
    await expect(inspector).toHaveCount(0);
    await page.getByRole("button", { name: /护栏/ }).click();
    await expect(inspector).toBeVisible();

    // 5. Switch between Sessions / Activity / Decisions tabs
    await page.getByRole("button", { name: /全部动态/ }).click();
    await expect(page.locator(".rm-feed")).toBeVisible();
    await page.getByRole("button", { name: /关键决策/ }).click();
    await expect(page.locator(".rm-feed")).toBeVisible();

    expect(errors).toEqual([]);
  });
});
