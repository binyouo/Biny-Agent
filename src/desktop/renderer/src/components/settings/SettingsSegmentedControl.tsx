import { useId } from "react";
import { LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { spring } from "../../motionTokens.js";

/** 原生单选保留方向键与焦点语义，外层只负责分段样式；选中滑块在选项间滑动。 */
export function SettingsSegmentedControl<T extends string>({ label, labelledBy, value, options, disabled, onChange }: {
  label: string;
  labelledBy?: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  disabled?: boolean;
  onChange(value: T): void;
}): React.JSX.Element {
  const name = useId();
  const reduceMotion = useReducedMotion() ?? false;
  // LayoutGroup 以 useId 区分实例，同页多个分段控件的滑块互不串位。
  return <LayoutGroup id={name}>
    <div aria-label={labelledBy ? undefined : label} aria-labelledby={labelledBy} className="settings-segmented" role="radiogroup">
      {options.map((option) => <label key={option.value}>
        <input checked={value === option.value} disabled={disabled} name={name} onChange={() => onChange(option.value)} type="radio" value={option.value} />
        <span>
          {value === option.value ? <motion.span aria-hidden="true" className="settings-segmented-thumb" layoutId="thumb"
            transition={reduceMotion ? { duration: 0 } : spring.moderate} /> : null}
          {option.label}
        </span>
      </label>)}
    </div>
  </LayoutGroup>;
}
