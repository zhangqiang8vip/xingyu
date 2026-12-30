"use client";

import type { ComponentProps } from "react";
import { Streamdown } from "streamdown";
import { createCodePlugin } from "@streamdown/code";
import { createCjkPlugin } from "@streamdown/cjk";

const codePlugin = createCodePlugin({
  themes: ["github-light", "github-dark"],
});

const cjkPlugin = createCjkPlugin({
  singleTilde: false,
});

const PLUGINS = {
  code: codePlugin,
  cjk: cjkPlugin,
};

type Props = {
  children: string;
  components?: ComponentProps<typeof Streamdown>["components"];
  isAnimating?: boolean;
  className?: string;
};

export default function StreamdownClient({
  children,
  components,
  isAnimating = false,
  className,
}: Props) {
  return (
    <Streamdown
      mode={isAnimating ? "streaming" : "static"}
      isAnimating={isAnimating}
      plugins={PLUGINS}
      controls={false}
      lineNumbers={false}
      shikiTheme={["github-light", "github-dark"]}
      components={components}
      className={className}
    >
      {children}
    </Streamdown>
  );
}
