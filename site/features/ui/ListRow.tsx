import type { ElementType, ReactNode } from "react";

/** HIG-style inset row: leading slot, content slot, trailing accessory. */
export default function ListRow({
  as: Component = "div",
  leading,
  children,
  trailing,
  className,
  ...rest
}: {
  as?: ElementType;
  leading?: ReactNode;
  children?: ReactNode;
  trailing?: ReactNode;
  className?: string;
} & Record<string, unknown>) {
  return (
    <Component {...rest} className={["ui-list-row", className].filter(Boolean).join(" ")}>
      {leading ? <div className="ui-list-row-leading">{leading}</div> : null}
      <div className="ui-list-row-content">{children}</div>
      {trailing ? <div className="ui-list-row-trailing" aria-hidden="true">{trailing}</div> : null}
    </Component>
  );
}
