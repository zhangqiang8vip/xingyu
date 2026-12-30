"use client";

import { useMemo } from "react";
import { PatchDiff } from "@pierre/diffs/react";
import type { ParsedDiffFile } from "./diff-viewer";

function serializeUnifiedFile(file: ParsedDiffFile): string {
  const oldPath = file.tag === "A" ? "/dev/null" : `a/${file.path}`;
  const newPath = file.tag === "D" ? "/dev/null" : `b/${file.path}`;
  const lines = [`--- ${oldPath}`, `+++ ${newPath}`];
  for (const row of file.rows) {
    if (row.t === "hunk") lines.push(row.c);
    else if (row.t === "add") lines.push(`+${row.c}`);
    else if (row.t === "del") lines.push(`-${row.c}`);
    else lines.push(` ${row.c}`);
  }
  return lines.join("\n") + "\n";
}

export default function PierrePatchDiff({
  file,
  mode,
  isDark,
}: {
  file: ParsedDiffFile;
  mode: "unified" | "split";
  isDark: boolean;
}) {
  const patch = useMemo(() => serializeUnifiedFile(file), [file]);
  return (
    <PatchDiff
      patch={patch}
      disableWorkerPool={true}
      options={{
        diffStyle: mode,
        themeType: isDark ? "dark" : "light",
        disableFileHeader: true,
        overflow: "scroll",
      }}
    />
  );
}
