import type { ElementType, ReactNode } from "react";

export type CardOptions = {
  featured?: boolean;
  tone?: "plain" | "tinted";
  className?: string;
};

export function cardClassName({ featured = false, tone = "plain", className }: CardOptions = {}) {
  return [
    "ui-card",
    tone === "tinted" ? "ui-card-tinted" : "",
    featured ? "featured" : "",
    className,
  ].filter(Boolean).join(" ");
}

/**
 * Low-level container. `as` lets a card be a link, a button or a library
 * component without wrapping it in another element (which would break the
 * existing grid and hover selectors).
 */
export default function Card({
  as: Component = "div",
  children,
  featured,
  tone,
  className,
  ...rest
}: CardOptions & {
  as?: ElementType;
  children?: ReactNode;
} & Record<string, unknown>) {
  return (
    <Component {...rest} className={cardClassName({ featured, tone, className })}>
      {children}
    </Component>
  );
}
