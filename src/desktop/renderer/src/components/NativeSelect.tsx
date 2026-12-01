import React, { type ComponentProps } from "react";

export function NativeSelect({ children, ...props }: ComponentProps<"select">): React.JSX.Element {
  return (
    <select {...props}>
      <button style={{ all: "unset", display: "contents" }} type="button">
        {React.createElement("selectedcontent")}
      </button>
      {children}
    </select>
  );
}
