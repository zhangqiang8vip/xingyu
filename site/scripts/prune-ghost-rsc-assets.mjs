import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const clientDir = path.join(root, "dist", "client");
const manifestPaths = [
  path.join(root, "dist", "server", "__vite_rsc_assets_manifest.js"),
  path.join(root, "dist", "server", "ssr", "__vite_rsc_assets_manifest.js"),
];

let totalPruned = 0;
for (const manifestPath of manifestPaths) {
  if (!fs.existsSync(manifestPath)) continue;
  const raw = fs.readFileSync(manifestPath, "utf8");
  const prefixMatch = raw.match(/^export\s+default\s+/);
  if (!prefixMatch) continue;
  const jsonText = raw.slice(prefixMatch[0].length).replace(/;\s*$/, "");
  let manifest;
  try {
    manifest = JSON.parse(jsonText);
  } catch {
    continue;
  }

  let prunedHere = 0;
  const pruneList = (list) => {
    if (!Array.isArray(list)) return list;
    return list.filter((item) => {
      if (typeof item !== "string" || !item.startsWith("/assets/")) return true;
      const diskPath = path.join(clientDir, item.slice(1));
      if (!fs.existsSync(diskPath)) {
        prunedHere += 1;
        return false;
      }
      return true;
    });
  };

  if (manifest && typeof manifest === "object") {
    for (const bucket of [manifest.clientReferenceDeps, manifest.serverResources]) {
      if (!bucket || typeof bucket !== "object") continue;
      for (const entry of Object.values(bucket)) {
        if (!entry || typeof entry !== "object") continue;
        if (Array.isArray(entry.js)) entry.js = pruneList(entry.js);
        if (Array.isArray(entry.css)) entry.css = pruneList(entry.css);
      }
    }
  }

  if (prunedHere > 0) {
    fs.writeFileSync(manifestPath, `export default ${JSON.stringify(manifest, null, 2)};\n`, "utf8");
    totalPruned += prunedHere;
  }
}

if (totalPruned > 0) {
  console.log(`[postbuild] Pruned ${totalPruned} ghost RSC asset manifest reference(s).`);
}
