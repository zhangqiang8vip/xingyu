import type { Element, ElementContent, Root } from "hast";
import { toText } from "hast-util-to-text";
import { createLowlight } from "lowlight";
import { visit } from "unist-util-visit";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

const lowlight = createLowlight({
  bash,
  css,
  diff,
  dockerfile,
  go,
  javascript,
  json,
  markdown,
  python,
  rust,
  sql,
  typescript,
  xml,
  yaml,
});

lowlight.registerAlias({
  bash: ["sh", "shell", "zsh"],
  javascript: ["js", "jsx", "mjs", "cjs"],
  typescript: ["ts", "tsx"],
  python: ["py"],
  xml: ["html", "svg"],
  yaml: ["yml"],
  markdown: ["md"],
  rust: ["rs"],
});

const PLAIN_TEXT = new Set(["mermaid", "xingyu-block", "xingyu-document", "plaintext", "text", "txt"]);

export default function rehypeCoreHighlight() {
  return (tree: Root) => {
    visit(tree, "element", (node: Element, _index, parent) => {
      if (node.tagName !== "code" || !parent || parent.type !== "element" || parent.tagName !== "pre") {
        return;
      }
      const classes: unknown = node.properties?.className;
      const list: string[] = Array.isArray(classes)
        ? classes.map(String)
        : typeof classes === "string"
          ? classes.split(/\s+/)
          : [];
      const langClass = list.find((c: string) => c.startsWith("language-"));
      const lang = langClass ? langClass.slice("language-".length).toLowerCase() : "";
      if (!lang || PLAIN_TEXT.has(lang) || !lowlight.registered(lang)) {
        return;
      }
      try {
        const result = lowlight.highlight(lang, toText(node, { whitespace: "pre" }));
        node.children = result.children as ElementContent[];
        if (!list.includes("hljs")) {
          node.properties = { ...node.properties, className: [...list, "hljs"] };
        }
      } catch {
        // Keep unhighlighted text on grammar error.
      }
    });
  };
}
