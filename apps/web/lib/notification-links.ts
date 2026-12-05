"use client";

import { create } from "zustand";
import { useBrandMode } from "./brand-mode";
import { useStudio } from "./store";

/** A workspace (and tab) a notification asked the Workspaces page to show. */
export const useWorkspaceTarget = create<{ workspaceId: string | null; tab: "team" | null }>(() => ({
  workspaceId: null,
  tab: null,
}));

/**
 * Several CatGPT screens keep their selection in memory rather than in the URL.
 * This moves a notification link's parameters into those stores and returns
 * the plain path to navigate to.
 */
export function applyNotificationUrl(url: string): { path: string; notificationId: string | null } {
  const u = new URL(url, window.location.origin);
  const take = (key: string) => {
    const value = u.searchParams.get(key);
    u.searchParams.delete(key);
    return value;
  };
  const notificationId = take("n");
  if (u.pathname === "/") {
    const chat = take("chat");
    if (chat) useStudio.getState().openConversation(chat);
  }
  if (u.pathname === "/workspaces") {
    const workspaceId = take("ws");
    const tab = take("tab") === "team" ? "team" : null;
    if (workspaceId) useWorkspaceTarget.setState({ workspaceId, tab });
  }
  // The CRM page reads ?brand=&lead= from the address itself.
  const brand = u.pathname === "/crm" ? null : take("brand");
  if (brand) useBrandMode.getState().setBrandId(brand);
  return { path: `${u.pathname}${u.search}`, notificationId };
}

/** True while a bell dropdown is open, so live alerts don't cover it. */
export const useBellOpen = create<{ open: boolean }>(() => ({ open: false }));
