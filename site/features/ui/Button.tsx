import type { ButtonHTMLAttributes } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "link";
export type ButtonSize = "sm" | "md" | "lg";

export type ButtonOptions = {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
};

/** Share the primitive's look with links and library-provided anchors. */
export function buttonAttrs({
  variant = "secondary",
  size = "md",
  className,
}: ButtonOptions = {}) {
  return {
    className: ["ui-button", className].filter(Boolean).join(" "),
    "data-variant": variant,
    "data-size": size,
  };
}

export default function Button({
  variant = "secondary",
  size = "md",
  className,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & ButtonOptions) {
  return <button {...buttonAttrs({ variant, size, className })} type={type} {...rest} />;
}
