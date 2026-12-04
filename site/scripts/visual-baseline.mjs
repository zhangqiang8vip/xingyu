/**
 * Frontend visual baseline: capture a curated set of screenshots, then compare
 * a fresh capture against the committed baseline.
 *
 *   node scripts/visual-baseline.mjs capture
 *   node scripts/visual-baseline.mjs check
 *
 * `capture` refreshes the backstage screenshots through the existing Worker
 * harness and captures public pages from the running dev server at 127.0.0.1:3000.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const baselineDir = resolve("visual-baseline");
const currentDir = resolve(baselineDir, "current");
const backstageDir = resolve("visual-backstage");
const devOrigin = "http://127.0.0.1:3000";
const pixelTolerance = 16;
const maxDiffRatio = 0.005;

const adminFiles = {
  "admin-browse-desktop.png": "axis-desktop-browse.png",
  "admin-home-desktop.png": "axis-desktop-home.png",
  "admin-articles-desktop.png": "axis-desktop-articles.png",
  "admin-categories-desktop.png": "axis-desktop-categories.png",
  "admin-home-phone-dark.png": "axis-phone-dark-home.png",
};
const publicPages = [
  { file: "home-desktop.png", path: "/", width: 1440, height: 900, dark: false, fullPage: true },
  { file: "home-phone-dark.png", path: "/", width: 390, height: 844, dark: true, fullPage: true },
  { file: "archive-desktop.png", path: "/archive", width: 1440, height: 900, dark: false, fullPage: true },
  { file: "reader-desktop.png", path: "/", width: 1440, height: 900, dark: false, reader: true },
  { file: "reader-phone.png", path: "/", width: 390, height: 844, dark: false, reader: true },
];

function chromePath() {
  const candidates = [process.env.CHROME_PATH, process.env.PUPPETEER_EXECUTABLE_PATH,
    "/usr/bin/google-chrome", "/usr/bin/chromium",
    "C:/Program Files/Google/Chrome/Application/chrome.exe"].filter(Boolean);
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error("Chrome/Chromium is required for visual baselines");
  return found;
}

async function capturePublic(browser) {
  for (const page of publicPages) {
    const context = await browser.createBrowserContext();
    const tab = await context.newPage();
    await tab.setViewport({ width: page.width, height: page.height, deviceScaleFactor: 1 });
    if (page.dark) await tab.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
    await tab.goto(devOrigin + page.path + "?v=visual-baseline", { waitUntil: "networkidle0", timeout: 60000 });
    if (page.reader) {
      await tab.click(".post-card");
      await tab.waitForSelector(".reader-panel", { timeout: 15000 });
      await new Promise((done) => setTimeout(done, 400));
    }
    await tab.screenshot({ path: resolve(currentDir, page.file), fullPage: Boolean(page.fullPage), animations: "disabled" });
    await context.close();
    console.log("CAPTURE", page.file);
  }
}

async function capture() {
  mkdirSync(currentDir, { recursive: true });
  execFileSync(process.execPath, ["scripts/visual-backstage-acceptance.mjs"], {
    env: { ...process.env, CHROME_PATH: chromePath() }, stdio: "inherit",
  });
  for (const [target, source] of Object.entries(adminFiles)) {
    copyFileSync(resolve(backstageDir, source), resolve(currentDir, target));
    console.log("CAPTURE", target);
  }
  const browser = await puppeteer.launch({ headless: true, executablePath: chromePath(), args: ["--no-sandbox"] });
  try { await capturePublic(browser); } finally { await browser.close(); }
}

async function imageDiff(before, after) {
  const a = await sharp(before).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const b = await sharp(after).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  if (a.info.width !== b.info.width || a.info.height !== b.info.height) return 1;
  let changed = 0;
  for (let i = 0; i < a.data.length; i += a.info.channels) {
    for (let channel = 0; channel < a.info.channels; channel++) {
      if (Math.abs(a.data[i + channel] - b.data[i + channel]) > pixelTolerance) { changed++; break; }
    }
  }
  return changed / (a.info.width * a.info.height);
}

async function check() {
  const missing = [];
  for (const file of readdirSync(baselineDir).filter((name) => name.endsWith(".png"))) {
    const current = resolve(currentDir, file);
    if (!existsSync(current)) { missing.push(file); continue; }
    const ratio = await imageDiff(resolve(baselineDir, file), current);
    const ok = ratio <= maxDiffRatio;
    console.log((ok ? "PASS " : "FAIL ") + file + " diff=" + (ratio * 100).toFixed(3) + "%");
    if (!ok) missing.push(file);
  }
  if (missing.length) throw new Error("visual baseline drift: " + missing.join(", "));
}

const mode = process.argv[2] ?? "check";
if (mode === "capture") await capture();
else if (mode === "check") await check();
else throw new Error("usage: visual-baseline.mjs capture|check");
