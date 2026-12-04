/**
 * Runs the vendored `@xingyu/components` project's own CI from the site root.
 *
 * The library in `packages/xingyu-components` is deliberately a self-contained
 * subproject (own package.json, tsconfig, tests and gallery). Its React tests
 * import compiled output, so this runner builds `dist/` first, then runs the
 * library's `ci` script. Keeping it here means the merged repository still
 * verifies both projects with one command.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("../packages/xingyu-components/", import.meta.url));
if (!existsSync(packageRoot)) {
  console.error("Vendored component library is missing: " + packageRoot);
  process.exit(1);
}

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const result = spawnSync(npm, ["run", "ci"], {
  cwd: packageRoot,
  stdio: "inherit",
  shell: process.platform === "win32",
});

if (result.error) {
  console.error("Failed to run the component library CI: " + result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
