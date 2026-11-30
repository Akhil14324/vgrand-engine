import { Clapperboard, Crown, Megaphone, MessageCircleHeart, Radar, ShieldCheck, type LucideIcon } from "lucide-react";
import type { MarketingAgentKey } from "@catgpt/types";

/** Look of each agent: avatar gradient, accent ring and icon. */
export const AGENT_LOOK: Record<MarketingAgentKey, { icon: LucideIcon; gradient: string; ring: string; soft: string; text: string }> = {
  strategist: { icon: Crown, gradient: "from-slate-600 to-slate-900", ring: "ring-slate-500/50", soft: "bg-slate-500/10", text: "text-slate-700 dark:text-slate-300" },
  analyst: { icon: Radar, gradient: "from-sky-500 to-indigo-600", ring: "ring-sky-500/50", soft: "bg-sky-500/10", text: "text-sky-700 dark:text-sky-300" },
  content: { icon: Clapperboard, gradient: "from-pink-500 to-orange-400", ring: "ring-pink-500/50", soft: "bg-pink-500/10", text: "text-pink-700 dark:text-pink-300" },
  ads: { icon: Megaphone, gradient: "from-amber-400 to-red-500", ring: "ring-amber-500/50", soft: "bg-amber-500/10", text: "text-amber-700 dark:text-amber-300" },
  lead: { icon: MessageCircleHeart, gradient: "from-emerald-400 to-teal-600", ring: "ring-emerald-500/50", soft: "bg-emerald-500/10", text: "text-emerald-700 dark:text-emerald-300" },
  reviewer: { icon: ShieldCheck, gradient: "from-violet-500 to-fuchsia-600", ring: "ring-violet-500/50", soft: "bg-violet-500/10", text: "text-violet-700 dark:text-violet-300" },
};
