import { DocumentRenderer } from "../../packages/xingyu-components/src/react/index.tsx";

/**
 * Renders a validated `xingyu-document/v1` payload with the merged component
 * library. The caller must run `parseXingyuDocument` first so malformed or
 * unknown documents fall back to the original fenced code block instead of a
 * renderer error state. Styles come from `XingyuDocumentStyles`, which the
 * Markdown layer mounts only when a document is present.
 */
export default function XingyuDocumentView({ source }: { source: string }) {
  return <DocumentRenderer source={source} />;
}
