"use client";

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import type {
  NotificationCategory,
  NotificationConfigDto,
  NotificationDto,
  NotificationPageDto,
  NotificationPreferencesDto,
  PushDeviceDto,
} from "@catgpt/types";
import { apiFetch } from "./api";
import { useAuth } from "./auth";

export interface NotificationFilter {
  unreadOnly?: boolean;
  category?: NotificationCategory;
}

const KEYS = {
  all: ["notifications"] as const,
  lists: ["notifications", "list"] as const,
  list: (f: NotificationFilter) => ["notifications", "list", f] as const,
  unread: ["notifications", "unread"] as const,
  prefs: ["notifications", "preferences"] as const,
  config: ["notifications", "config"] as const,
  devices: ["notifications", "devices"] as const,
};

type Pages = InfiniteData<NotificationPageDto, string | null>;

export function useNotifications(filter: NotificationFilter = {}, opts: { limit?: number; enabled?: boolean } = {}) {
  const { user } = useAuth();
  const limit = opts.limit ?? 20;
  return useInfiniteQuery({
    queryKey: [...KEYS.list(filter), limit],
    enabled: !!user && opts.enabled !== false,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams({ limit: String(limit) });
      if (pageParam) q.set("cursor", pageParam);
      if (filter.unreadOnly) q.set("unread", "true");
      if (filter.category) q.set("category", filter.category);
      return apiFetch<NotificationPageDto>(`/notifications?${q}`);
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** Kept current by the live stream; refetched on focus in case the stream was down. */
export function useUnreadCount() {
  const { user } = useAuth();
  return useQuery({
    queryKey: KEYS.unread,
    enabled: !!user,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    queryFn: async () => (await apiFetch<{ unread: number }>("/notifications/unread-count")).unread,
  });
}

export const setUnread = (qc: QueryClient, unread: number) => qc.setQueryData(KEYS.unread, unread);
export const refreshPreferences = (qc: QueryClient) => qc.invalidateQueries({ queryKey: KEYS.prefs });
export const refreshLists = (qc: QueryClient) => qc.invalidateQueries({ queryKey: KEYS.lists });

function editLists(qc: QueryClient, fn: (items: NotificationDto[]) => NotificationDto[]) {
  qc.setQueriesData<Pages>({ queryKey: KEYS.lists }, (old) =>
    old ? { ...old, pages: old.pages.map((p) => ({ ...p, items: fn(p.items) })) } : old,
  );
}

/** Optimistic change, then the server's count; a failure refetches the truth. */
function useInboxMutation<V>(
  request: (v: V) => Promise<{ unread: number }>,
  apply: (items: NotificationDto[], v: V) => NotificationDto[],
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: request,
    onMutate: async (v: V) => {
      await qc.cancelQueries({ queryKey: KEYS.lists });
      editLists(qc, (items) => apply(items, v));
    },
    onSuccess: (r) => setUnread(qc, r.unread),
    onSettled: () => void qc.invalidateQueries({ queryKey: KEYS.all, predicate: (q) => q.queryKey[1] === "list" || q.queryKey[1] === "unread" }),
  });
}

export const useMarkRead = () =>
  useInboxMutation(
    (id: string) => apiFetch<{ unread: number }>(`/notifications/${id}/read`, { method: "POST" }),
    (items, id) => items.map((n) => (n.id === id ? { ...n, read: true } : n)),
  );

export const useMarkAllRead = () =>
  useInboxMutation(
    (_: void) => apiFetch<{ unread: number }>("/notifications/read-all", { method: "POST" }),
    (items) => items.map((n) => ({ ...n, read: true })),
  );

export const useDeleteNotification = () =>
  useInboxMutation(
    (id: string) => apiFetch<{ unread: number }>(`/notifications/${id}`, { method: "DELETE" }),
    (items, id) => items.filter((n) => n.id !== id),
  );

export const useClearNotifications = () =>
  useInboxMutation(
    (_: void) => apiFetch<{ unread: number }>("/notifications", { method: "DELETE" }),
    () => [],
  );

export function useNotificationPreferences() {
  const { user } = useAuth();
  return useQuery({
    queryKey: KEYS.prefs,
    enabled: !!user,
    refetchOnWindowFocus: true,
    queryFn: () => apiFetch<NotificationPreferencesDto>("/notifications/preferences"),
  });
}

export function useSavePreferences() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<NotificationPreferencesDto>) =>
      apiFetch<NotificationPreferencesDto>("/notifications/preferences", { method: "PUT", json: patch }),
    onMutate: (patch) => {
      qc.setQueryData<NotificationPreferencesDto>(KEYS.prefs, (old) => (old ? { ...old, ...patch } : old));
    },
    onSuccess: (saved) => qc.setQueryData(KEYS.prefs, saved),
    onError: () => void qc.invalidateQueries({ queryKey: KEYS.prefs }),
  });
}

export function useNotificationConfig() {
  const { user } = useAuth();
  return useQuery({
    queryKey: KEYS.config,
    enabled: !!user,
    staleTime: 10 * 60_000,
    queryFn: () => apiFetch<NotificationConfigDto>("/notifications/config"),
  });
}

export function usePushDevices() {
  const { user } = useAuth();
  return useQuery({
    queryKey: KEYS.devices,
    enabled: !!user,
    queryFn: async () => (await apiFetch<{ items: PushDeviceDto[] }>("/notifications/devices")).items,
  });
}

export function useRemoveDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<void>(`/notifications/devices/${id}`, { method: "DELETE" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: KEYS.devices }),
  });
}
