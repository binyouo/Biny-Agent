import { fileResourceLocation } from "../fileResourceLocation.js";
import { Icon } from "./Icon.js";
import { FileTypeMarker } from "./workspace/FileTypeMarker.js";

export function FileLinkCard({ path, description, onPreviewFile }: { path: string; description?: string; onPreviewFile(path: string): void }): React.JSX.Element {
  const normalized = path.replaceAll("\\", "/");
  const separator = normalized.lastIndexOf("/");
  const name = separator < 0 ? normalized : normalized.slice(separator + 1);
  const dir = separator < 0 ? "" : normalized.slice(0, separator);
  const location = fileResourceLocation(path);
  return (
    <button className="markdown-file-link" onClick={() => onPreviewFile(path)} title={`在右侧预览 ${path}`} type="button">
      <span className="markdown-file-link-icon"><FileTypeMarker name={name} /></span>
      <span className="markdown-file-link-main">
        <span className="markdown-file-link-title"><span className="markdown-file-link-name">{name}</span>{location ? <span className="biny-output-location">{location}</span> : null}</span>
        {description || dir ? <span className="markdown-file-link-dir">{description ?? dir}</span> : null}
      </span>
      <span className="markdown-file-link-open"><Icon name="arrow-up-right" size={13} /></span>
    </button>
  );
}
