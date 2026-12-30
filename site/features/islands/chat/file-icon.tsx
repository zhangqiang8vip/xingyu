"use client";

// Lightweight static extension mapper using selected MIT-licensed SVGs from material-icon-theme
// stored under /images/file-icons/ so the client bundle never embeds all 1,200+ icons.

const EXT_TO_ICON: Record<string, string> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "react_ts",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "react",
  go: "go",
  py: "python",
  rs: "rust",
  css: "css",
  scss: "css",
  less: "css",
  html: "html",
  htm: "html",
  md: "markdown",
  mdx: "markdown",
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  sql: "database",
  db: "database",
  sqlite: "database",
  sh: "console",
  bash: "console",
  zsh: "console",
  ps1: "powershell",
  psm1: "powershell",
  svg: "svg",
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  avif: "image",
  mp4: "video",
  webm: "video",
  mov: "video",
  pdf: "pdf",
  diff: "diff",
  patch: "diff",
  env: "settings",
  ini: "settings",
  conf: "settings",
  txt: "document",
  csv: "document",
  log: "document",
};

const NAME_TO_ICON: Record<string, string> = {
  dockerfile: "settings",
  makefile: "console",
  "go.mod": "go",
  "go.sum": "go",
  "package.json": "json",
  "tsconfig.json": "json",
  ".gitignore": "settings",
  ".env": "settings",
};

export function resolveFileIconName(path: string): string {
  const clean = String(path || "").replace(/\\/g, "/").split(":")[0] || "";
  const base = (clean.split("/").pop() || "").toLowerCase();
  if (NAME_TO_ICON[base]) return NAME_TO_ICON[base]!;
  const dot = base.lastIndexOf(".");
  if (dot >= 0) {
    const ext = base.slice(dot + 1);
    if (EXT_TO_ICON[ext]) return EXT_TO_ICON[ext]!;
  }
  return "file";
}

export function FileTypeIcon({ path, size = 14 }: { path: string; size?: number }) {
  const icon = resolveFileIconName(path);
  return (
    <img
      src={`/images/file-icons/${icon}.svg`}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      className="xy-file-type-ic"
      loading="lazy"
      decoding="async"
    />
  );
}
