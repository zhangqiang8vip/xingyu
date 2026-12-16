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
    await expect(page.getByRole("link", { name: /Open Studio/ })).toBeVisible();
    await page.getByRole("button", { name: /Switch to Chinese|切换到英文/ }).click();
    await expect(page.getByRole("link", { name: /进入工作台/ })).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("collaboration workspace supports calm review, topology toggle, inline dispatch, and file locks", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/studio?demo=1&view=rooms", { waitUntil: "networkidle" });

    // 1. Clean title & NO unsolicited auto-popping modal on load
    await expect(page.getByRole("heading", { name: "多端协作", level: 1 })).toBeVisible();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("多 Agent 作战工作室");
    await expect(page.locator("body")).not.toContainText("文件租约硬锁台");

    // 2. Compact online devices strip -> expand & collapse silk-hairline topology
    const topoToggle = page.getByRole("button", { name: "展开拓扑" });
    await expect(topoToggle).toHaveAttribute("aria-expanded", "false");
    await topoToggle.click();
    await expect(page.getByRole("button", { name: "收起拓扑" })).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("button", { name: "收起拓扑" }).click();
    await expect(page.getByRole("button", { name: "展开拓扑" })).toHaveAttribute("aria-expanded", "false");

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
    await expect(page.locator(".rm-thread-stream")).not.toContainText("确认此方案");

    // 4. Master-Detail thread switching + Inline Quick Composer Dock
    const inbox = page.getByRole("complementary", { name: "会话列表" });
    await inbox.getByRole("button").nth(1).click();
    const dockInput = page.locator(".rm-dock-input");
    await dockInput.fill("请同步补充单元测试并回报结果");
    await page.locator(".rm-dock").getByRole("button", { name: "发送" }).click();
    await expect(page.locator(".rm-thread-stream")).toContainText("请同步补充单元测试并回报结果");

    // 5. File lock acquire & release in Guardrail Inspector
    const inspector = page.getByRole("complementary", { name: "协作护栏" });
    await expect(inspector).toBeVisible();
    await inspector.getByRole("button", { name: "锁定文件" }).click();
    await inspector.getByPlaceholder(/文件路径或目录/).fill("site/features/islands/rooms/index.tsx");
    await inspector.getByRole("button", { name: "锁定 30 分钟" }).click();
    await expect(inspector).toContainText("site/features/islands/rooms/index.tsx");

    // Toggle inspector off and back on
    await page.getByRole("button", { name: /护栏/ }).click();
    await expect(inspector).toHaveCount(0);
    await page.getByRole("button", { name: /护栏/ }).click();
    await expect(inspector).toBeVisible();

    // 6. Switch between Threads / Activity / Decisions tabs
    await page.getByRole("button", { name: /全部动态/ }).click();
    await expect(page.locator(".rm-timeline")).toBeVisible();
    await page.getByRole("button", { name: /关键决策/ }).click();
    await expect(page.getByRole("heading", { name: "已确认的关键决策" })).toBeVisible();

    expect(errors).toEqual([]);
  });
});
