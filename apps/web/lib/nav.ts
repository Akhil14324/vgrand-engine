import {
  CalendarDays,
  Clapperboard,
  Film,
  Flame,
  Instagram,
  BarChart3,
  Bot,
  SearchCheck,
  MessageCircleReply,
  MessagesSquare,
  ImageIcon,
  LayoutGrid,
  Compass,
  Contact,
  ListChecks,
  Rocket,
  Target,
  TrendingUp,
  Store,
  QrCode,
  Youtube,
  PanelBottom,
  Wrench,
  Share2,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  icon: LucideIcon;
  label: string;
  href: string;
  /** Optional section heading; a heading is shown when the group changes. */
  group?: string;
}

export interface NavGroup {
  icon: LucideIcon;
  label: string;
  items: NavItem[];
}

/** Top-level nav rows rendered above the collapsible groups. */
export const NAV_ITEMS: NavItem[] = [
  { icon: LayoutGrid, label: "Workspace", href: "/workspaces" },
];

/** Collapsible sidebar sections - children are real routes, same for every user. */
export const NAV_GROUPS: NavGroup[] = [
  {
    icon: Rocket,
    label: "Brand Engine",
    items: [
      { icon: Store, label: "Brand", href: "/brand" },
      { icon: ImageIcon, label: "Library", href: "/library" },
      { icon: CalendarDays, label: "Social Calendar", href: "/calendar" },
      { icon: Clapperboard, label: "Video Tracker", href: "/video-tracker" },
      { icon: PanelBottom, label: "Creator Strip", href: "/creator-strip" },
      { icon: Bot, label: "Marketing Agents", href: "/marketing-agents" },
      { icon: SearchCheck, label: "Local SEO", href: "/seo" },
      { icon: Contact, label: "CRM", href: "/crm" },
      { icon: QrCode, label: "Review QR", href: "/review-qr" },
      { icon: Compass, label: "Brand Strategist", href: "/guava" },
      { icon: Target, label: "B Camp", href: "/bcamp" },
      { icon: ListChecks, label: "Execution", href: "/execution" },
      { icon: TrendingUp, label: "Growth", href: "/growth" },
    ],
  },
  {
    icon: Share2,
    label: "Social Studio",
    items: [
      { icon: Clapperboard, label: "Reels", href: "/reels" },
      { icon: Film, label: "Shorts Factory", href: "/shorts" },
      { icon: Youtube, label: "YouTube", href: "/youtube" },
      { icon: MessageCircleReply, label: "IG Automations", href: "/automations" },
      { icon: MessagesSquare, label: "WhatsApp", href: "/whatsapp" },
      { icon: Target, label: "Meta Ads", href: "/meta-ads" },
      { icon: Instagram, label: "Instagram", href: "/instagram" },
      { icon: Flame, label: "Instagram Trends", href: "/instagram/trends" },
      { icon: BarChart3, label: "Instagram Insights", href: "/instagram-insights" },
    ],
  },
  {
    icon: Wrench,
    label: "Tools",
    items: [{ icon: Clapperboard, label: "AI Shooting Director", href: "/tools/shooting-guide" }],
  },
];
