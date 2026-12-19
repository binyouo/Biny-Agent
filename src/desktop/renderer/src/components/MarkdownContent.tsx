import { useChatResponseSettings } from "../chatResponseSettings.js";
import React, { createContext, isValidElement, lazy, memo, Suspense, useContext, useEffect, useMemo, useState } from "react";
import Markdown, { defaultUrlTransform, type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkBreaks from "remark-breaks";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkCjkStrikethrough from "remark-cjk-friendly-gfm-strikethrough";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remend from "remend";
import { useInlineImage } from "../inlineImage.js";
import { openDeepLink } from "../deepLinks.js";
import { MarkdownCodeBlock } from "./MarkdownCodeBlock.js";
import { FileLinkCard } from "./FileLinkCard.js";
import { MarkdownTable } from "./MarkdownTable.js";
import { MarkdownImage } from "./MarkdownImage.js";
import { Icon } from "./Icon.js";
import { MarkdownWebLink } from "./MarkdownWebLink.js";
import { MarkdownMedia } from "./MarkdownMedia.js";
import { createMarkdownBlockParser } from "../markdownBlocks.js";
import type { PluggableList } from "unified";

const InfographicBlock = lazy(() => import("./InfographicBlock.js").then(module => ({ default: module.InfographicBlock })));
const PatternBlock = lazy(() => import("./PatternBlock.js").then(module => ({ default: module.PatternBlock })));

const baseRehypePlugins: PluggableList = [rehypeRaw, [rehypeSanitize, {
  ...defaultSchema,
  tagNames: [...defaultSchema.tagNames ?? [], "mark", "video", "audio", "source"],
  attributes: { ...defaultSchema.attributes,
    code: [...defaultSchema.attributes?.code ?? [], ["className", /^language-./, "math-inline", "math-display"]],
    video: ["src", "controls", "poster", "width", "height", "preload", "loop", "muted"], audio: ["src", "controls", "preload", "loop", "muted"], source: ["src", "type"] },
  protocols: { ...defaultSchema.protocols, href: [...defaultSchema.protocols?.href ?? [], "biny", "file"], src: [...defaultSchema.protocols?.src ?? [], "file", "data"] }
}]];

let loadedKatexRehypePlugins: PluggableList | undefined;
let katexLoadPromise: Promise<PluggableList> | undefined;

function loadKatexRehypePlugins(): Promise<PluggableList> {
  if (loadedKatexRehypePlugins) return Promise.resolve(loadedKatexRehypePlugins);
  if (!katexLoadPromise) {
    katexLoadPromise = Promise.all([
      import("rehype-katex"),
      // 按需加载 KaTeX 样式；Node 单测环境无 CSS loader 时安全忽略。
      import("katex/dist/katex.min.css").catch(() => undefined)
    ]).then(([katexModule]) => {
      loadedKatexRehypePlugins = [
        ...baseRehypePlugins,
        [katexModule.default, { throwOnError: false, errorColor: "var(--biny-text-secondary)", trust: false }]
      ];
      return loadedKatexRehypePlugins;
    });
  }
  return katexLoadPromise;
}

function mayContainMath(text: string, singleDollarMath: boolean): boolean {
  return singleDollarMath ? text.includes("$") : text.includes("$$");
}
const StreamingContext = createContext(false);
const WordRevealContext = createContext(false);
const christmasMarker = "<--Christmas-->";
const MermaidBlock = lazy(() => import("./MermaidBlock.js").then(module => ({ default: module.MermaidBlock })));
const transformUrl: NonNullable<React.ComponentProps<typeof Markdown>["urlTransform"]> = (url, key, node) => {
  if (key === "href" && (url.startsWith("biny://") || url.startsWith("file://"))) return url;
  if (key === "src" && node.tagName === "img" && (url.startsWith("file://") || /^data:image\/(?:png|jpe?g|gif|webp|avif|svg\+xml);/i.test(url))) return url;
  if ((key === "src" && ["video", "audio", "source"].includes(node.tagName)) || (key === "poster" && node.tagName === "video")) {
    return /^file:\/\//i.test(url) || /^[A-Za-z]:[\\/]/.test(url) ? url : defaultUrlTransform(url);
  }
  return defaultUrlTransform(url);
};

const MarkdownBlock = memo(function MarkdownBlock({ content, components, remarkPlugins, rehypePlugins, streaming }: {
  content: string;
  components: Components;
  remarkPlugins: PluggableList;
  rehypePlugins: PluggableList;
  streaming: boolean;
}): React.JSX.Element {
  return <StreamingContext.Provider value={streaming}><Markdown urlTransform={transformUrl} components={components} remarkPlugins={remarkPlugins}
    rehypePlugins={rehypePlugins}>{content}</Markdown></StreamingContext.Provider>;
});

function MarkdownParagraph({ node: _node, children, ...props }: React.ComponentProps<"p"> & ExtraProps): React.JSX.Element {
  const reveal = useContext(WordRevealContext);
  const visible = React.Children.toArray(children).filter(child => child !== "");
  if (visible.length === 1 && isValidElement<{ node?: { tagName?: string } }>(visible[0]) && visible[0].props.node?.tagName === "img") return <>{children}</>;
  return <p {...props}>{reveal ? revealWords(children) : children}</p>;
}

interface MarkdownContentProps {
  content: string;
  projectId: string;
  variant?: string;
  breaks?: boolean;
  streaming?: boolean;
  onPreviewFile(path: string): void;
  onOpenExternal(url: string): void;
}

export const MarkdownContent = memo(function MarkdownContent({
  content,
  projectId,
  variant,
  breaks,
  streaming = false,
  onPreviewFile,
  onOpenExternal
}: MarkdownContentProps): React.JSX.Element {
  const { markdown, singleDollarMath, openLinksInBrowser } = useChatResponseSettings();
  const parseBlocks = useMemo(() => createMarkdownBlockParser(), []);
  const [wasStreaming, setWasStreaming] = useState(streaming);
  useEffect(() => { if (streaming) setWasStreaming(true); }, [streaming]);
  const partitioned = streaming || wasStreaming;
  const displayContent = markdown ? content.replaceAll(christmasMarker, "🎄") : content;
  const needsMath = markdown && mayContainMath(displayContent, singleDollarMath);
  const [katexPlugins, setKatexPlugins] = useState<PluggableList | undefined>(() => loadedKatexRehypePlugins);
  useEffect(() => {
    if (!needsMath || katexPlugins) return;
    let active = true;
    void loadKatexRehypePlugins().then((plugins) => { if (active) setKatexPlugins(plugins); });
    return () => { active = false; };
  }, [needsMath, katexPlugins]);
  const activeRehypePlugins = needsMath && katexPlugins ? katexPlugins : baseRehypePlugins;
  const blocks = useMemo(() => {
    if (!markdown) return [];
    if (!partitioned) return [displayContent];
    const parsed = parseBlocks(displayContent);
    if (!streaming) return parsed;
    return [...parsed.slice(0, -1), remend(parsed.at(-1) ?? "", { linkMode: "text-only" })];
  }, [displayContent, markdown, parseBlocks, partitioned, streaming]);
  const remarkPlugins = useMemo(
    () => [[remarkGfm, { singleTilde: false }], remarkCjkFriendly, [remarkCjkStrikethrough, { singleTilde: false }],
      ...(breaks ? [remarkBreaks] : []), [remarkMath, { singleDollarTextMath: singleDollarMath }]] as PluggableList,
    [breaks, singleDollarMath]
  );
  const components = useMemo<Components>(() => ({
    p: MarkdownParagraph,
    a({ node: _node, children, ...props }) {
      const href = props.href;
      const path = localPathFromHref(href);
      if (path) return <FileLinkCard onPreviewFile={onPreviewFile} path={path} />;
      if (href?.startsWith("biny://")) {
        if (/^biny:\/\/(?:date|project|file|thread|memory|snippet|scratch|skill|mcp|model|provider|tool|task|cron|plan)\//u.test(href)) {
          return <LocalReferenceLink href={href} projectId={projectId}>{children}</LocalReferenceLink>;
        }
        return (
          <a
            {...props}
            className="markdown-deeplink"
            onClick={(event) => {
              event.preventDefault();
              openDeepLink(href);
            }}
            title="在 Biny 中打开"
          >{children}</a>
        );
      }
      const externalUrl = href && /^https?:\/\//i.test(href) ? href : undefined;
      const isAnchor = !externalUrl && Boolean(href?.startsWith("#"));
      if (externalUrl) return <MarkdownWebLink href={externalUrl} internalByDefault={openLinksInBrowser} onOpenExternal={onOpenExternal}>{children}</MarkdownWebLink>;
      return <a {...props} rel="noreferrer" target={isAnchor ? undefined : "_blank"}>{children}</a>;
    },
    code({ className, children }) {
      if (className) return <code className={className}>{children}</code>;
      return <code>{children}</code>;
    },
    img({ alt, src, title }) {
      const source = typeof src === "string" ? src : undefined;
      const path = localPathFromHref(source);
      if (path) return <InlineImage alt={alt ?? ""} path={path} projectId={projectId} />;
      if (!source) return null;
      return <MarkdownImage key={source} alt={alt ?? ""} src={source} title={title} />;
    },
    video({ node, src, poster, width, height, loop, muted, children }) {
      return <MarkdownMedia kind="video" projectId={projectId} src={src} sources={mediaSources(node)} poster={poster}
        width={width} height={height} loop={loop} muted={muted}>{children}</MarkdownMedia>;
    },
    audio({ node, src, loop, muted, children }) {
      return <MarkdownMedia kind="audio" projectId={projectId} src={src} sources={mediaSources(node)} loop={loop} muted={muted}>{children}</MarkdownMedia>;
    },
    source() { return null; },
    pre: function Pre({ children }) {
      const isStreaming = useContext(StreamingContext);
      const block = fencedCode(children);
      if (block.language?.toLowerCase() === "mermaid") return <Suspense fallback={<MarkdownCodeBlock code={block.code} language="mermaid" />}><MermaidBlock code={block.code} isStreaming={isStreaming} /></Suspense>;
      if (block.language?.toLowerCase() === "infographic") return <Suspense fallback={<MarkdownCodeBlock code={block.code} language="infographic" />}><InfographicBlock code={block.code} isStreaming={isStreaming} /></Suspense>;
      if (["strudel", "tidal"].includes(block.language?.toLowerCase() ?? "")) return <Suspense fallback={<MarkdownCodeBlock code={block.code} language={block.language} />}><PatternBlock code={block.code} isStreaming={isStreaming} /></Suspense>;
      return <MarkdownCodeBlock code={block.code} language={block.language} isStreaming={isStreaming} />;
    },
    table: function Table({ children }) {
      const isStreaming = useContext(StreamingContext);
      return <MarkdownTable streaming={isStreaming}>{children}</MarkdownTable>;
    }
  }), [onOpenExternal, onPreviewFile, projectId, openLinksInBrowser]);
  if (!markdown) return <div className={`markdown-body is-plain-text${variant ? ` ${variant}` : ""}`}>{content}</div>;
  const lastBlockIndex = blocks.length - 1;
  return (
    <WordRevealContext.Provider value={partitioned}><div className={variant ? `markdown-body ${variant}` : "markdown-body"} data-streaming={streaming || undefined}>
      {blocks.map((block, index) => <MarkdownBlock key={index} content={block} components={components} remarkPlugins={remarkPlugins} rehypePlugins={activeRehypePlugins} streaming={streaming && index === lastBlockIndex} />)}
    </div></WordRevealContext.Provider>
  );
});

function mediaSources(node?: ExtraProps["node"]): { src?: string; type?: string }[] {
  return node?.children.flatMap(child => child.type === "element" && child.tagName === "source"
    ? [{ src: typeof child.properties.src === "string" ? child.properties.src : undefined, type: typeof child.properties.type === "string" ? child.properties.type : undefined }] : []) ?? [];
}

const wordSegments = new Intl.Segmenter("zh", { granularity: "word" });
function revealWords(node: React.ReactNode): React.ReactNode {
  return React.Children.toArray(node).map((child, index) => {
    let revealed: React.ReactNode = child;
    if (typeof child === "string") {
      revealed = [...wordSegments.segment(child)].map(({ segment }, wordIndex) => /\s/u.test(segment)
        ? <React.Fragment key={wordIndex}>{segment}</React.Fragment> : <span key={wordIndex} className="markdown-stream-word">{segment}</span>);
    } else if (isValidElement<{ className?: string; children?: React.ReactNode; node?: { tagName?: string } }>(child)) {
      const tag = typeof child.type === "string" ? child.type : child.props.node?.tagName;
      const skip = (tag && ["code", "pre", "math", "svg", "img"].includes(tag)) || child.props.className?.includes("katex");
      if (!skip && child.props.children !== undefined) revealed = React.cloneElement(child, undefined, revealWords(child.props.children));
    }
    return <React.Fragment key={index}>{revealed}</React.Fragment>;
  });
}

function LocalReferenceLink({ href, projectId, children }: { href: string; projectId: string; children: React.ReactNode }): React.JSX.Element {
  const [valid, setValid] = useState<boolean>();
  useEffect(() => {
    let active = true;
    setValid(undefined);
    void window.biny.referenceResolve(projectId, href).then(() => { if (active) setValid(true); })
      .catch(() => { if (active) setValid(false); });
    return () => { active = false; };
  }, [href, projectId]);
  if (valid === false) return <span className="markdown-reference-invalid" title="引用已失效">{children}（已失效）</span>;
  return <a className="markdown-deeplink" href={href} onClick={(event) => { event.preventDefault(); openDeepLink(href); }}
    title={valid ? "打开本地引用" : "正在验证引用"}>{children}</a>;
}

function InlineImage({ alt, path, projectId }: { alt: string; path: string; projectId: string }): React.JSX.Element {
  const source = useInlineImage(projectId, path);
  if (!source) return <span className="markdown-image-fallback"><Icon name="file" size={12} /><span>{alt || path}</span></span>;
  return <MarkdownImage key={source} src={source} alt={alt || path.split("/").pop() || "图片"} local />;
}

function fencedCode(children: React.ReactNode): { code: string; language?: string } {
  const element = (Array.isArray(children) ? children : [children])
    .find((child): child is React.ReactElement<{ className?: string; children?: React.ReactNode }> => isValidElement(child));
  const language = /language-([\w+#.-]+)/.exec(element?.props.className ?? "")?.[1];
  return { code: extractText(element ? element.props.children : children).replace(/\n$/, ""), language };
}

function localPathFromHref(href?: string): string | undefined {
  if (!href || href.startsWith("#") || (/^[A-Za-z][A-Za-z\d+.-]*:/.test(href) && !href.startsWith("file://"))) return undefined;
  const isFileUrl = href.startsWith("file://");
  const encoded = isFileUrl ? href.slice("file://".length)
    .replace(/^localhost(?=\/(?!\/))/i, "").replace(/^\/([A-Za-z]:\/)/, "$1") : href;
  let decoded = encoded;
  try {
    decoded = decodeURIComponent(encoded);
  } catch {}
  if (isFileUrl || encoded.startsWith("./")) return stripLineSuffix(decoded);
  return looksLikePath(decoded) ? stripLineSuffix(decoded) : undefined;
}

function stripLineSuffix(path: string): string {
  return path.replace(/(?::\d+){1,2}$/, "");
}

function looksLikePath(value: string): boolean {
  return !value.includes(" ") && (/^(?:\.\/|\.\.\/|\/|[\w.-]+\/)/.test(value) || /\.[A-Za-z0-9]{1,8}(?::\d+)?$/.test(value));
}

function extractText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (node && typeof node === "object" && "props" in node) {
    return extractText((node as React.ReactElement<{ children?: React.ReactNode }>).props.children);
  }
  return "";
}
