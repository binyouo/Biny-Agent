import { Tooltip } from "@astryxdesign/core/Tooltip";
import { Icon } from "../Icon.js";
import type { DesktopModelConnectionTestResult } from "../../../../protocol.js";

export function ModelTestStatusIcon({ testing, lastResult }: {
  testing: boolean;
  lastResult?: DesktopModelConnectionTestResult;
}): React.JSX.Element {
  return testing ? <Icon className="icon-spin" name="loader" size={14} />
    : lastResult?.ok ? <Icon className="is-ok" name="circle-check" size={14} />
    : lastResult ? <Icon className="is-error" name="circle-close" size={14} />
    : <Icon name="flask" size={14} />;
}

export function ModelTestButton({ testing, disabled, label, onClick }: {
  testing: boolean;
  disabled?: boolean;
  label: string;
  onClick(): void;
}): React.JSX.Element {
  return (
    <Tooltip delay={150} content={label}>
      <button
        aria-label={label}
        className={`provider-test-button model-test-button${testing ? " is-testing" : ""}`}
        disabled={disabled || testing}
        onClick={onClick}
        type="button"
      >
        {testing ? <Icon className="icon-spin" name="loader" size={16} /> : <Icon name="flask" size={16} />}
      </button>
    </Tooltip>
  );
}

export function ModelTestResult({ result }: { result?: DesktopModelConnectionTestResult }): React.JSX.Element | null {
  if (!result) return null;
  return (
    <div className={`connection-test-result${result.ok ? " is-ok" : " is-error"}`} role="status">
      <span>{result.ok
        ? `测试通过${result.latencyMs === undefined ? "" : ` · ${(result.latencyMs / 1000).toFixed(1)} 秒`}`
        : "测试失败"}</span>
      {!result.ok && result.message ? <pre>{result.message}</pre> : null}
    </div>
  );
}
