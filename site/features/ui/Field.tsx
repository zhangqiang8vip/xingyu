import { useId, type ReactNode } from "react";

export type FieldControlProps = {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
};

export default function Field({
  label,
  hint,
  error,
  hiddenLabel = false,
  bare = false,
  required = false,
  children,
  className,
  id,
}: {
  label: string;
  hint?: string;
  error?: string;
  hiddenLabel?: boolean;
  bare?: boolean;
  required?: boolean;
  children: ReactNode | ((control: FieldControlProps) => ReactNode);
  className?: string;
  id?: string;
}) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const describedBy = error ? `${controlId}-error` : hint ? `${controlId}-hint` : undefined;
  const control: FieldControlProps = {
    id: controlId,
    ...(describedBy ? { "aria-describedby": describedBy } : {}),
    ...(error ? { "aria-invalid": true } : {}),
  };

  return (
    <div
      className={["ui-field", className].filter(Boolean).join(" ")}
      data-hidden-label={hiddenLabel || undefined}
      data-bare={bare || undefined}
      data-invalid={error ? true : undefined}
    >
      <label className="ui-field-label" htmlFor={controlId}>
        {label}
        {required ? <span aria-hidden="true"> *</span> : null}
      </label>
      {typeof children === "function" ? children(control) : children}
      {error ? (
        <span className="ui-field-error" id={`${controlId}-error`} aria-live="polite">{error}</span>
      ) : hint ? (
        <span className="ui-field-hint" id={`${controlId}-hint`}>{hint}</span>
      ) : null}
    </div>
  );
}
