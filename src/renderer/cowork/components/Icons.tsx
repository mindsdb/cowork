// App-wide icon set — Lucide (lucide-react), consolidated in ENG-634.
//
// Same call-style API as the old hand-rolled set: `Ico.search(16)` renders a
// 16px icon. Keys are stable — several call sites resolve them dynamically
// from data (`Ico[connector.logo]`, `Ico[item.icon]`), so never rename or
// remove a key without grepping for its string form too.
//
// Stroke weight and the size scale live in ui/Icon.tsx: the line is fixed
// per size step and sizes snap to 12/14/16/20/32. No per-icon weights; a
// heavier glyph is a design-system conversation, not a local override.
//
// Kept hand-rolled: brand marks (mindsdb, googleDrive) — Lucide ships no
// brand icons — and the composer's solid stop/pause glyphs, which are
// deliberately smaller than Lucide's filled shapes to fit the composer
// button design.
import {
  AppWindow,
  ArrowDown,
  ArrowLeftRight,
  Bell,
  SquarePen,
  ArrowUp,
  ArrowUpLeft,
  ArrowUpRight,
  Bot,
  Box,
  Brain,
  Building2,
  CalendarClock,
  ChartColumn,
  FileChartColumn,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Columns2,
  CodeXml,
  Copy,
  Database,
  Download,
  Ellipsis,
  EllipsisVertical,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  Gamepad2,
  Globe,
  GraduationCap,
  Image,
  Info,
  KeyRound,
  LayoutGrid,
  Link,
  Plug,
  List,
  ListChecks,
  Lock,
  Maximize,
  Maximize2,
  Mail,
  Menu,
  MessagesSquare,
  Mic,
  Minimize,
  Minimize2,
  MousePointer2,
  AudioLines,
  MicOff,
  Monitor,
  Moon,
  Palette,
  PanelLeft,
  PanelRight,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  TextCursor,
  Paperclip,
  Pencil,
  Phone,
  Play,
  Pin,
  Plus,
  Power,
  PowerOff,
  Presentation,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  FlaskConical,
  FileStack,
  SquareCheckBig,
  Sun,
  Table,
  Telescope,
  Terminal,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  TriangleAlert,
  Undo2,
  Upload,
  UserPlus,
  UserRound,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  X,
} from 'lucide-react';
import type { ComponentType } from 'react';
import type { LucideProps } from 'lucide-react';
import { Icon, type IconSize } from './ui/Icon';

// (Component, default size) → the old call-style drawer fn.
const ico = (Cmp: ComponentType<LucideProps>, d: IconSize = 16) => (s: IconSize = d) => <Icon of={Cmp} size={s} />;

const Ico = {
  search:   ico(Search),
  bell:     ico(Bell),
  newTask:  ico(SquarePen),
  chats:    ico(MessagesSquare),
  list:     ico(List),
  // A plan: the page builder's brief card in a chat.
  listChecks: ico(ListChecks),
  // 2x2 grid — used in the Projects page view-toggle.
  grid:     ico(LayoutGrid),
  image:    ico(Image),
  sidebar:  ico(PanelLeft),
  panel:    ico(PanelRight),
  sidebarCollapseLeft: ico(PanelLeftClose),
  sidebarExpandRight:  ico(PanelLeftOpen),
  panelCollapseRight:  ico(PanelRightClose),
  panelExpandLeft:     ico(PanelRightOpen),
  maximize:            ico(Maximize2),
  minimize:            ico(Minimize2),
  pointer:             ico(MousePointer2),
  textCursor:          ico(TextCursor),
  menu:     ico(Menu),
  sun:      ico(Sun),
  moon:     ico(Moon),
  // Retro gamepad — the 8-Bit skin toggle.
  gamepad:  ico(Gamepad2),
  // Painter's palette — the Custom (design-your-own) skin.
  palette:  ico(Palette),
  power:    ico(Power),
  // Disconnect / power-off — reads as "click to turn off".
  powerOff: ico(PowerOff),
  // Message-action affordances under each Anton turn.
  copy:     ico(Copy),
  refresh:  ico(RotateCw),
  thumbUp:  ico(ThumbsUp),
  thumbDown: ico(ThumbsDown),
  chevronRight: ico(ChevronRight),
  code:     ico(CodeXml),
  plus:     ico(Plus),
  folder:   ico(Folder),
  computer: ico(Monitor),
  info:     ico(Info),
  phone:    ico(Smartphone),
  clock:    ico(Clock),
  sparkle:  ico(Sparkles),
  // The sample repository's Try it card on Factory's Welcome view.
  flask:    ico(FlaskConical),
  // Live Artifacts as a place (nav, search type, its page); sparkle stays the
  // agent's own actions.
  fileStack: ico(FileStack),
  slider:   ico(SlidersHorizontal),
  settings: ico(Settings),
  pin:      ico(Pin),
  play:     ico(Play),
  // The video preview's player (ENG-6072).
  volume:   ico(Volume2),
  volumeOff: ico(VolumeX),
  fullscreen: ico(Maximize),
  fullscreenExit: ico(Minimize),
  chevDown: ico(ChevronDown, 14),
  chevUp: ico(ChevronUp, 14),
  chevRight: ico(ChevronRight, 14),
  chevLeft: ico(ChevronLeft, 14),
  mic:      ico(Mic),
  voice:    ico(AudioLines),
  micOff:   ico(MicOff),
  call:     ico(Phone),
  // Up arrow — the composer's send affordance.
  send:     ico(ArrowUp),
  attach:   ico(Paperclip),
  download: ico(Download),
  check:    ico(Check, 14),
  // Rounded-square card with an inner tick — the onboarding "Get to know
  // Cowork" / "you've got the basics" glyph.
  taskCheck: ico(SquareCheckBig),
  // Settings › Standards and learning.
  graduationCap: ico(GraduationCap),
  // Terminal prompt: the user's own terminal tabs.
  terminal: ico(Terminal),
  more:     ico(Ellipsis),
  // Vertical 3-dot kebab — per-row task action menu in the sidebar and
  // the chat header.
  moreVert: ico(EllipsisVertical),
  // Pencil — rename action.
  edit:     ico(Pencil),
  // Trash — delete action.
  trash:    ico(Trash2),
  // Move to project — folder + inbound arrow.
  moveTo:   ico(FolderInput),
  // Schedule — calendar/clock blend.
  schedule: ico(CalendarClock),
  doc:      ico(FileText),
  globe:    ico(Globe),
  brain:    ico(Brain),
  columns:  ico(Columns2),
  swap:     ico(ArrowLeftRight),
  database: ico(Database),
  mail:     ico(Mail),
  upload:   ico(Upload),
  wifi:     ico(Wifi),
  key:      ico(KeyRound),
  lock:     ico(Lock),
  people:   ico(Users),
  // Office block: "Everyone at ‹org›" when sharing.
  building: ico(Building2),
  // A single person — "created by another member" marker (ENG-2979).
  // Not `people`: that one already means "Restricted" access.
  user:     ico(UserRound),
  // Share with one named person — a live app's "Share with…".
  userPlus: ico(UserPlus),
  robot:    ico(Bot),
  link:     ico(Link),
  plug:     ico(Plug),
  // Connect Apps and Data: the plug alone.
  connectApps: ico(Plug),
  // Isometric cube — a discrete composable unit; Skills library nav.
  cube:     ico(Box),
  // External link — "opens in browser" affordance.
  externalLink: ico(ExternalLink, 14),
  // Close glyph — any dismissable affordance.
  close:    ico(X, 14),
  // Eye / eye-off — masked API key fields in Settings.
  eye:      ico(Eye, 14),
  eyeOff:   ico(EyeOff, 14),
  // ── Artifact-viewer top-bar icons ─────────────────────────────────────
  // "Open the artifact's local folder".
  openFolder:   ico(FolderOpen),
  // Manual reload of the preview.
  reload:       ico(RefreshCw),
  undo:         ico(Undo2, 14),
  // Errors the previewed page reported about itself (ENG-3002).
  warning:      ico(TriangleAlert),
  // "Open in the default browser".
  arrowDown: ico(ArrowDown),
  arrowUpRight: ico(ArrowUpRight),
  // "Insert into the input above" — task-mode sample prompts (ENG-1594).
  arrowUpLeft: ico(ArrowUpLeft, 14),
  // ── Task-mode pills / chips (ENG-1594) ────────────────────────────────
  presentation: ico(Presentation),
  appWindow:    ico(AppWindow),
  table:        ico(Table),
  chartColumn:  ico(ChartColumn),
  report:       ico(FileChartColumn),
  telescope:    ico(Telescope),
  // Save — thinking-step marker (mdb-ai adapter `step.icon` string).
  save:     ico(Save),

  // ── Hand-rolled exceptions (no Lucide equivalent) ─────────────────────
  // Brand marks: Lucide ships no brand icons.
  notion: (s = 16) => <svg width={s} height={s} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4.46 4.21c.75.6 1.03.56 2.43.47l13.2-.8c.28 0 .05-.28-.04-.32L17.86 2c-.42-.33-.98-.7-2.06-.6L3.02 2.32c-.47.05-.56.28-.38.47zm.8 3.08v13.9c0 .74.37 1.03 1.21.98l14.51-.84c.84-.05.94-.56.94-1.17V6.35c0-.6-.24-.94-.75-.89L6.01 6.33c-.56.05-.75.33-.75.96zm14.32.75c.1.42 0 .84-.42.89l-.7.14v10.26c-.61.33-1.17.52-1.64.52-.75 0-.94-.24-1.5-.94l-4.57-7.19v6.96l1.45.33s0 .84-1.17.84l-3.22.19c-.1-.19 0-.65.33-.75l.84-.23V9.86l-1.17-.1c-.09-.42.14-1.02.8-1.07l3.46-.23 4.76 7.28V9.3l-1.21-.14c-.1-.52.28-.89.75-.94zM1.94 1.04 15.25.06c1.63-.14 2.05-.05 3.08.7l4.25 2.98c.7.51.93.65.93 1.21v16.35c0 1.03-.37 1.63-1.68 1.73L6.38 23.95c-.98.05-1.45-.09-1.96-.74L1.3 19.14c-.56-.75-.79-1.3-.79-1.96V2.65c0-.84.38-1.53 1.43-1.61z"/></svg>,
  // Official Drive mark (same geometry as public/logos/google_drive.svg),
  // filled with currentColor so it sits monochrome alongside the neutral menu
  // icons instead of the brand green.
  googleDrive: (s = 16) => <svg width={s} height={s} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.01 1.485c-2.082 0-3.754.02-3.743.047.01.02 1.708 3.001 3.774 6.62l3.76 6.574h3.76c2.081 0 3.753-.02 3.742-.047-.005-.02-1.708-3.001-3.775-6.62l-3.76-6.574zm-4.76 1.73a789.828 789.861 0 0 0-3.63 6.319L0 15.868l1.89 3.298 1.885 3.297 3.62-6.335 3.618-6.33-1.88-3.287C8.1 4.704 7.255 3.22 7.25 3.214zm2.259 12.653-.203.348c-.114.198-.96 1.672-1.88 3.287a423.93 423.948 0 0 1-1.698 2.97c-.01.026 3.24.042 7.222.042h7.244l1.796-3.157c.992-1.734 1.85-3.23 1.906-3.323l.104-.167h-7.249z"/></svg>,
  mindsdb:  (s = 14) => <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M3 17v3h3M21 7V4h-3M3 7V4h3M21 17v3h-3"/><circle cx="12" cy="12" r="4"/></svg>,
  // Solid composer glyphs — sized to the composer button design (Lucide's
  // filled Square/Pause fill the full 24-grid and read too heavy here).
  stop:     (s = 16) => <svg width={s} height={s} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>,
  pause:    (s = 16) => <svg width={s} height={s} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>,
};

export default Ico;
