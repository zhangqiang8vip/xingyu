"use client";

import "../../packages/xingyu-components/src/styles.css";

/**
 * Keeps the merged component-library stylesheet out of articles that contain no
 * `xingyu-document` block. Mirrors `MarkdownKatexStyles`: the CSS becomes its
 * own asset and is only requested by pages that actually render a document.
 */
export default function XingyuDocumentStyles() {
  return null;
}
