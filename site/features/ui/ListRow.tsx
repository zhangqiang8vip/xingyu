import type { ElementType, ReactNode } from "react";

/** HIG-style inset row: leading slot, content slot, trailing accessory. */
export default function ListRow({
  as: Component = "div",
  leading,
  children,
  trailing,
  wideTrailing = false,
  trailingHidden = false,
  className,
  ...rest
}: {
  as?: ElementType;
  leading?: ReactNode;
  children?: ReactNode;
  trailing?: ReactNode;
  /** Let the accessory grow beyond the default 32px circle (admin action rows). */
  wideTrailing?: boolean;
  /** Decorative accessories such as a chevron should not be announced. */
  trailingHidden?: boolean;
  className?: string;
} & Record<string, unknown>) {
  return (
    <Component
      {...rest}
      className={["ui-list-row", className].filter(Boolean).join(" ")}
      data-wide-trailing={wideTrailing || undefined}
    >
      {leading ? <div className="ui-list-row-leading">{leading}</div> : null}
      <div className="ui-list-row-content">{children}</div>
      {trailing ? <div className="ui-list-row-trailing" aria-hidden={trailingHidden || undefined}>{trailing}</div> : null}
    </Component>
  );
}
