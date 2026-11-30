/** About 页仅展示应用标识、版本号与核心外部链接，保持简洁且不触发额外配置读取。 */
import { useEffect, useRef, useState } from "react";
import { AppIcon } from "../AppIcon.js";
import { Icon } from "../Icon.js";

const WEBSITE_URL = "https://biny.online";
const GITHUB_URL = "https://github.com/binyouo/Biny-Agent";

function GitHubIcon({ size = 15 }: { size?: number }): React.JSX.Element {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 0c6.63 0 12 5.276 12 11.79-.001 5.067-3.29 9.567-8.175 11.187-.6.118-.825-.25-.825-.56 0-.398.015-1.665.015-3.242 0-1.105-.375-1.813-.81-2.181 2.67-.295 5.475-1.297 5.475-5.822 0-1.297-.465-2.344-1.23-3.169.12-.295.54-1.503-.12-3.125 0 0-1.005-.324-3.3 1.209a11.32 11.32 0 00-3-.398c-1.02 0-2.04.133-3 .398-2.295-1.518-3.3-1.209-3.3-1.209-.66 1.622-.24 2.83-.12 3.125-.765.825-1.23 1.887-1.23 3.169 0 4.51 2.79 5.527 5.46 5.822-.345.294-.66.81-.765 1.577-.69.31-2.415.81-3.495-.973-.225-.354-.9-1.223-1.845-1.209-1.005.015-.405.56.015.781.51.28 1.095 1.327 1.23 1.666.24.663 1.02 1.93 4.035 1.385 0 .988.015 1.916.015 2.196 0 .31-.225.664-.825.56C3.303 21.374-.003 16.867 0 11.791 0 5.276 5.37 0 12 0z" />
    </svg>
  );
}

export function SettingsAbout({
  version,
  onOpenExternal
}: {
  version: string;
  onOpenExternal?(url: string): Promise<void>;
}): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<string>();
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(copyTimer.current);
    };
  }, []);

  const displayVersion = version.startsWith("v") ? version : `v${version}`;

  const openLink = (url: string): void => {
    setNotice(undefined);
    const open = onOpenExternal ?? window.biny?.openExternal;
    if (!open) return;
    void open(url).catch(() => {
      if (mounted.current) setNotice("无法打开外部链接，请稍后重试。");
    });
  };

  const copyVersion = (): void => {
    setNotice(undefined);
    if (!navigator.clipboard?.writeText) {
      setNotice("当前环境不支持剪贴板写入。");
      return;
    }
    void navigator.clipboard.writeText(`Biny ${displayVersion}`).then(() => {
      if (!mounted.current) return;
      setCopied(true);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => {
        if (mounted.current) setCopied(false);
      }, 2000);
    }).catch(() => {
      if (mounted.current) setNotice("复制失败，请重试。");
    });
  };

  return (
    <div className="about-settings">
      <div className="about-main">
        <AppIcon className="about-mark" size={64} />

        <div className="about-brand">
          <div className="about-title-row">
            <h3>Biny</h3>
            <button
              type="button"
              className="about-version"
              onClick={copyVersion}
              title="点击复制版本号"
              aria-label={copied ? "已复制版本号" : `版本 ${displayVersion}，点击复制`}
            >
              {copied ? "已复制" : displayVersion}
            </button>
          </div>
          <p className="about-tagline">本地优先、记忆优先的智能助手</p>
        </div>

        <div className="about-links" aria-label="相关链接">
          <button
            type="button"
            className="about-link-button"
            onClick={() => openLink(WEBSITE_URL)}
          >
            <span className="about-link-icon" aria-hidden="true">
              <Icon name="globe" size={15} />
            </span>
            <span>biny.online</span>
            <span className="about-link-arrow" aria-hidden="true">
              <Icon name="arrow-up-right" size={13} />
            </span>
          </button>

          <button
            type="button"
            className="about-link-button"
            onClick={() => openLink(GITHUB_URL)}
          >
            <span className="about-link-icon" aria-hidden="true">
              <GitHubIcon size={15} />
            </span>
            <span>GitHub</span>
            <span className="about-link-arrow" aria-hidden="true">
              <Icon name="arrow-up-right" size={13} />
            </span>
          </button>
        </div>

        {notice ? <p className="about-notice" role="alert">{notice}</p> : null}
      </div>
    </div>
  );
}
