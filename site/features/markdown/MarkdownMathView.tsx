import type { ComponentProps } from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkMath from "remark-math";
import MarkdownKatexStyles from "./MarkdownKatexStyles";

type ReactMarkdownProps = ComponentProps<typeof ReactMarkdown>;

export default function MarkdownMathView({
  remarkPlugins = [],
  rehypePlugins = [],
  ...rest
}: ReactMarkdownProps) {
  return (
    <>
      <MarkdownKatexStyles />
      <ReactMarkdown
        {...rest}
        remarkPlugins={[...(remarkPlugins ?? []), remarkMath]}
        rehypePlugins={[...(rehypePlugins ?? []), rehypeKatex]}
      />
    </>
  );
}
