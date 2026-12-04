/**
 * Host adapter for the vendored `@xingyu/components` library.
 *
 * The library (site/packages/xingyu-components) is a self-contained project:
 * it owns its schemas, registry, React renderers, tests and gallery. This
 * module is the only place where XINGYU Web couples to it, so the library can
 * be split back out into its own package without touching business code.
 *
 * Trust boundary: only trusted, installed renderers run. Authored JSON can
 * never supply JSX, scripts, handlers, styles or network operations.
 */
import { parseDocument } from "../../packages/xingyu-components/src/core/index.ts";

export type XingyuDocumentParse =
  | { readonly ok: true; readonly document: { readonly version: 1; readonly blocks: readonly unknown[] } }
  | { readonly ok: false };

/**
 * Accepts a full `xingyu-document/v1` document, or a single library block that
 * gets wrapped into a one-block document. Anything else stays a fenced code
 * block in the reader; the source is never rewritten.
 */
export function parseXingyuDocument(source: string): XingyuDocumentParse {
  if (!source) return { ok: false };
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return { ok: false };
  }
  const candidate = isRecord(value) && !Array.isArray(value)
    && !("blocks" in value) && "type" in value && "props" in value
    ? { version: 1, blocks: [value] }
    : value;
  const parsed = parseDocument(JSON.stringify(candidate));
  if (!parsed.ok) return { ok: false };
  return { ok: true, document: parsed.document };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
