"use client";

import { createContext, useContext } from "react";
import type { MarketingAgentKey } from "@catgpt/types";

export type ModuleTab = "agents" | "chat" | "campaigns" | "calendar" | "approvals" | "activity" | "memory" | "settings";
export const MODULE_TABS: ModuleTab[] = ["agents", "chat", "campaigns", "calendar", "approvals", "activity", "memory", "settings"];

/**
 * Lets the chat advisors and the Agent Team panels hand work to each other
 * inside the one Marketing Agents module (open a chat, open a campaign).
 */
export interface MarketingModule {
  brandId: string;
  /** Whether the Agent Team can start a full campaign (not paused, not in manual mode). */
  canStartCampaign: boolean;
  openChat: (agent: MarketingAgentKey) => void;
  openCampaign: (id: string) => void;
}

export const MarketingModuleContext = createContext<MarketingModule | null>(null);
export const useMarketingModule = () => useContext(MarketingModuleContext);
