/**
 * 界面图标集。
 *
 * 统一使用 lucide 图标，保证线宽、端点和网格一致；调用方只认 `IconName`，不直接依赖图标库。
 * 新增图标在 `ICONS` 里补一项，`IconName` 随之更新。
 */
import React from "react";
import type { SVGProps } from "react";
import {
  Activity, Archive, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, AtSign, Bell, Box, Brain, BrainCircuit,
  Calendar, Camera, ChartColumn, Check, ChevronDown, CirclePlus, CircleCheck, CircleHelp, CircleX, Code, Copy,
  CornerDownRight, Cpu, Crop, Database, Diff, Download, Ellipsis, Eye, EyeOff, ExternalLink, File, FileDiff,
  FilePen, FileText, FlaskConical, FoldVertical, Folder, FolderOpen, Folders, GitBranch, GitCommitHorizontal,
  GitPullRequest, Globe, Goal, GripVertical, Hand, History, House, Image, Info, KeyRound, LayoutGrid, LayoutList,
  ListTree, LoaderCircle, Lock, Maximize2, Menu, MessageSquare, Mic, Minimize2, Minus, Monitor, MonitorCog,
  MonitorSmartphone, Moon, Network, PanelLeft, PanelRight, Paperclip, Pause, Pencil, PictureInPicture2, Pin, Play,
  Plug, Plus, Power, Puzzle, QrCode, Quote, Redo2, RefreshCw, Search, Server, Settings, Shield, SlidersHorizontal,
  Smartphone, Sparkles, Square, SquareDashedMousePointer, SquarePen, SquareTerminal, Sun, Target, Timer, Trash2,
  TriangleAlert, Undo2, User, Volume2, VolumeX, WandSparkles, Wrench, X, ZoomIn, ZoomOut
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

const ICONS = {
  at: AtSign,
  activity: Activity,
  add: Plus,
  archive: Archive,
  "arrow-down": ArrowDown,
  "arrow-left": ArrowLeft,
  "arrow-right": ArrowRight,
  "arrow-up": ArrowUp,
  "arrow-up-right": ArrowUpRight,
  bell: Bell,
  branch: GitBranch,
  brain: Brain,
  "brain-spark": BrainCircuit,
  calendar: Calendar,
  chart: ChartColumn,
  check: Check,
  "circle-add": CirclePlus,
  "circle-check": CircleCheck,
  "circle-close": CircleX,
  chevron: ChevronDown,
  close: X,
  loader: LoaderCircle,
  code: Code,
  compose: SquarePen,
  commit: GitCommitHorizontal,
  "corner-down-right": CornerDownRight,
  globe: Globe,
  "grip-vertical": GripVertical,
  copy: Copy,
  cube: Box,
  cpu: Cpu,
  database: Database,
  diff: Diff,
  display: Monitor,
  hand: Hand,
  crop: Crop,
  undo: Undo2,
  redo: Redo2,
  "zoom-in": ZoomIn,
  "zoom-out": ZoomOut,
  image: Image,
  camera: Camera,
  monitor: MonitorCog,
  "computer-history": History,
  download: Download,
  edit: Pencil,
  external: ExternalLink,
  expand: Maximize2,
  collapse: Minimize2,
  inspect: SquareDashedMousePointer,
  pip: PictureInPicture2,
  eye: Eye,
  "eye-off": EyeOff,
  file: File,
  "file-diff": FileDiff,
  "file-pen": FilePen,
  "file-text": FileText,
  flask: FlaskConical,
  fold: FoldVertical,
  folder: Folder,
  "folder-open": FolderOpen,
  "folder-panel": Folders,
  help: CircleHelp,
  home: House,
  info: Info,
  key: KeyRound,
  "list-tree": ListTree,
  lock: Lock,
  "layout-grid": LayoutGrid,
  "layout-list": LayoutList,
  menu: Menu,
  memory: Brain,
  "memory-off": Brain,
  message: MessageSquare,
  mic: Mic,
  minus: Minus,
  moon: Moon,
  more: Ellipsis,
  network: Network,
  paperclip: Paperclip,
  "panel-right": PanelRight,
  pin: Pin,
  person: User,
  phone: Smartphone,
  plug: Plug,
  power: Power,
  puzzle: Puzzle,
  qr: QrCode,
  quote: Quote,
  "pull-request": GitPullRequest,
  refresh: RefreshCw,
  remote: MonitorSmartphone,
  search: Search,
  server: Server,
  shield: Shield,
  sidebar: PanelLeft,
  settings: Settings,
  site: Globe,
  spark: Sparkles,
  stop: Square,
  pause: Pause,
  play: Play,
  sun: Sun,
  terminal: SquareTerminal,
  "target-circle": Target,
  "pause-outline": Pause,
  "play-outline": Play,
  target: Goal,
  timer: Timer,
  trash: Trash2,
  volume: Volume2,
  "volume-off": VolumeX,
  warning: TriangleAlert,
  sliders: SlidersHorizontal,
  wand: WandSparkles,
  wrench: Wrench
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

/** 播放控制保持实心，和描边版的 `*-outline` 区分。 */
const FILLED = new Set<IconName>(["play", "pause", "stop"]);

interface IconProps extends Omit<SVGProps<SVGSVGElement>, "ref"> {
  name: IconName;
  size?: number;
}

export function Icon({ name, size = 16, ...props }: IconProps): React.JSX.Element {
  const Glyph = ICONS[name];
  return (
    <Glyph aria-hidden="true" fill={FILLED.has(name) ? "currentColor" : "none"} size={size} strokeWidth={1.75} {...props}>
      {name === "memory-off" ? <path d="m4 4 16 16" /> : null}
    </Glyph>
  );
}

export function BinyMark({ size = 30 }: { size?: number }): React.JSX.Element {
  return (
    <svg aria-hidden="true" className="biny-mark" height={size} viewBox="0 0 32 32" width={size}>
      <rect fill="currentColor" height="30" rx="9" width="30" x="1" y="1" />
      <path d="M10 8.5h6.7c4 0 6.4 1.8 6.4 4.8 0 1.8-.9 3.2-2.6 4 2.2.7 3.4 2.2 3.4 4.4 0 3.4-2.8 5.8-7.2 5.8H10a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2Zm3.2 3v4.3h3.3c1.8 0 2.8-.8 2.8-2.2 0-1.4-1-2.1-3-2.1h-3.1Zm0 7.2v5.8h3.7c2.1 0 3.2-1 3.2-2.9 0-1.9-1.2-2.9-3.6-2.9h-3.3Z" fill="var(--mark-ink)" />
    </svg>
  );
}
