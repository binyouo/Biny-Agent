import React, { memo, type ReactNode } from "react";

export const Collapse = memo(function Collapse({
  open,
  children,
  className,
}: {
  open: boolean;
  children?: ReactNode;
  className?: string;
}): React.JSX.Element {
  return (
    <div
      aria-hidden={!open}
      className={`biny-collapse${open ? " is-open" : ""}${className ? ` ${className}` : ""}`}
      inert={!open}
    >
      <div className="biny-collapse-inner">
        <div className="biny-collapse-content">{children}</div>
      </div>
    </div>
  );
});
