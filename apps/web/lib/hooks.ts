"use client";

import { useEffect, useMemo, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import type {
  ApprovalLinkDto,
  BrandAssetDto,
  BrandDto,
  BrandMascotDto,
  BrandVoiceDto,
  CampaignPlanDto,
  ConversationDto,
  CreateApprovalLinkRequest,
  CreateBrandAssetRequest,
  CreateBrandRequest,
  CreateCampaignPlanRequest,
  CreateGenerationRequest,
  DocumentDto,
  GenerateBrandMascotRequest,
  GenerationDto,
  GenerationKind,
  MemoryDto,
  Paginated,
  RegenerateGenerationRequest,
  ShareLinkDto,
  BestTimeSlotDto,
  CalendarDayPostDto,
  CalendarDayPostRequest,
  CalendarFillRequest,
  CalendarPlanItemDto,
  HolidayDto,
  SocialAccountDto,
  SocialCalendarItemDto,
  PostingPlatform,
  PostingWeekDto,
  SavePostingTrackerRequest,
  SocialPlatformsDto,
  SocialPostContent,
  SocialPostDto,
  SocialPreviewRequest,
  SocialPreviewsDto,
  ThemeDto,
  UpdateBrandAssetRequest,
  UpdateBrandRequest,
  UpdateCampaignPlanRequest,
  UpdateCampaignPostRequest,
  UpdateConversationRequest,
  UpsertBrandMascotRequest,
  WorkspaceDetailDto,
  WorkspaceDto,
} from "@catgpt/types";
import { toast } from "@/components/ui/toaster";
import {
  ApiRequestError,
  SOCIAL_CHANNEL,
  SOCIAL_CONNECT_WINDOW,
  apiFetch,
  openSocialConnectPopup,
} from "./api";

/* --------------------------------- themes --------------------------------- */

export function useThemes() {
  return useQuery({
    queryKey: ["themes"],
    queryFn: () => apiFetch<{ items: ThemeDto[] }>("/themes"),
    select: (d) => d.items,
    staleTime: 60_000,
  });
}

/* ------------------------------- generations ------------------------------ */

export function useGenerations(filter?: {
  themeSlug?: string | null;
  conversationId?: string | null;
}) {
  const themeSlug = filter?.themeSlug ?? null;
  const conversationId = filter?.conversationId ?? null;
  return useQuery({
    queryKey: ["generations", themeSlug, conversationId],
    queryFn: () =>
      apiFetch<Paginated<GenerationDto>>(
        `/generations?limit=50${themeSlug ? `&themeSlug=${themeSlug}` : ""}${conversationId ? `&conversationId=${conversationId}` : ""}`,
      ),
    refetchInterval: (query) => {
      // Poll lightly while anything is in flight — SSE covers the selected
      // card, this keeps the sidebar/feed fresh for the rest.
      const pending = query.state.data?.items.some(
        (g) => g.status === "pending" || g.status === "processing",
      );
      return pending ? 4000 : false;
    },
  });
}

/** Library page size — each page is images only, so a full page is a full grid. */
const LIBRARY_PAGE_SIZE = 30;

/** Library grid, paged by cursor: one page at a time, the next page loads
 *  when the reader scrolls to the bottom (`fetchNextPage`). Keys start with
 *  "generations" so existing invalidations still refresh it. */
export function useLibraryInfinite(filter?: { themeSlug?: string | null }) {
  const themeSlug = filter?.themeSlug ?? null;
  return useInfiniteQuery({
    queryKey: ["generations", "library", themeSlug],
    queryFn: ({ pageParam }: { pageParam: string | null }) =>
      apiFetch<Paginated<GenerationDto>>(
        `/generations?images=true&limit=${LIBRARY_PAGE_SIZE}${themeSlug ? `&themeSlug=${themeSlug}` : ""}${pageParam ? `&cursor=${pageParam}` : ""}`,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
}

export function useGeneration(id: string | null) {
  return useQuery({
    queryKey: ["generation", id],
    queryFn: () => apiFetch<GenerationDto>(`/generations/${id}`),
    enabled: Boolean(id),
    refetchInterval: (query) =>
      query.state.data?.status === "pending" ||
      query.state.data?.status === "processing"
        ? 2000
        : false,
  });
}

interface CreateGenerationResponse {
  generationId: string;
  conversationId: string;
  status: string;
  kind: GenerationKind;
  /** Brand validation gaps (missing logo / colours / products) - shown, never silent. */
  brandWarnings?: string[];
  /** Set when the request became an AI carousel (the turn hosts its slides). */
  carouselId?: string;
}

export function useCreateGeneration() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateGenerationRequest) =>
      apiFetch<CreateGenerationResponse>("/generations", {
        method: "POST",
        json: body,
      }),
    onSuccess: (res, body) => {
      for (const w of res.brandWarnings ?? []) toast.info(w);
      // Seed the open chat's own list directly instead of only invalidating -
      // invalidating alone means the optimistic pendingTurn bubble sits there
      // for a whole extra round-trip (refetch) after the POST already told us
      // everything needed to show a placeholder. This is that exact chat's
      // query key (GenerationFeed never passes a themeSlug), so it can't leak
      // into an unrelated theme gallery or another conversation's list.
      const placeholder: GenerationDto = {
        id: res.generationId,
        userId: "",
        themeId: null,
        conversationId: res.conversationId,
        kind: res.kind,
        prompt: body.prompt,
        textResponse: null,
        provider: "openai",
        model: null,
        imageUrls: [],
        status: res.carouselId ? "processing" : "pending",
        error: null,
        metadata: res.carouselId ? { carouselHost: true, carouselId: res.carouselId } : null,
        parentId: body.parentId ?? null,
        createdAt: new Date().toISOString(),
      };
      qc.setQueryData<Paginated<GenerationDto>>(
        ["generations", null, res.conversationId],
        (old) =>
          old
            ? old.items.some((g) => g.id === placeholder.id)
              ? old
              : { ...old, items: [placeholder, ...old.items] }
            // Brand-new chat: no cached list yet - create one so the pending
            // bubble can hand off immediately instead of waiting on the
            // first-ever fetch for this conversation.
            : { items: [placeholder], nextCursor: null },
      );
      qc.setQueryData(["generation", res.generationId], placeholder);
      // Other filtered views (theme galleries, "all generations") and the
      // sidebar/quota still need a real refetch - just not on this critical path.
      qc.invalidateQueries({ queryKey: ["generations"] });
      qc.invalidateQueries({ queryKey: ["conversations"] });
      qc.invalidateQueries({ queryKey: ["usage"] });
    },
  });
}

export interface ImageUsageDto {
  used: number;
  limit: number;
  remaining: number;
  resetsAt: string;
}

export function useImageUsage() {
  return useQuery({
    queryKey: ["usage"],
    queryFn: () => apiFetch<ImageUsageDto>("/usage"),
    staleTime: 30_000,
  });
}

export function useRegenerate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      ...body
    }: RegenerateGenerationRequest & { id: string }) =>
      apiFetch<CreateGenerationResponse>(
        `/generations/${id}/regenerate`,
        { method: "POST", json: body },
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["generations"] });
      qc.invalidateQueries({ queryKey: ["conversations"] });
      qc.invalidateQueries({ queryKey: ["usage"] });
    },
  });
}

/** "Select image": make one image of a multi-image result the primary one. */
export function useSelectImage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, index }: { id: string; index: number }) =>
      apiFetch<GenerationDto>(`/generations/${id}/select-image`, {
        method: "POST",
        json: { index },
      }),
    onSuccess: (updated) => {
      qc.setQueryData(["generation", updated.id], updated);
      qc.setQueriesData<InfiniteData<Paginated<GenerationDto>> | Paginated<GenerationDto>>(
        { queryKey: ["generations"] },
        (old) => {
          if (!old) return old;
          const swap = (p: Paginated<GenerationDto>) => ({
            ...p,
            items: p.items.map((g) => (g.id === updated.id ? updated : g)),
          });
          return "pages" in old ? { ...old, pages: old.pages.map(swap) } : swap(old);
        },
      );
    },
  });
}

/** Stop a running turn — the worker keeps whatever it already produced. */
export function useCancelGeneration() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<void>(`/generations/${id}/cancel`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["generations"] });
      qc.invalidateQueries({ queryKey: ["conversations"] });
      qc.invalidateQueries({ queryKey: ["usage"] });
    },
  });
}

export function useDeleteGeneration() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<void>(`/generations/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["generations"] });
      qc.invalidateQueries({ queryKey: ["conversations"] });
    },
  });
}

/* ------------------------------ conversations ----------------------------- */

export function useConversations(
  opts: { archived?: boolean; search?: string } = {},
) {
  const search = opts.search?.trim();
  return useQuery({
    queryKey: [
      "conversations",
      opts.archived ? "archived" : "active",
      search ?? "",
    ],
    queryFn: () =>
      apiFetch<Paginated<ConversationDto>>(
        `/conversations?limit=50${opts.archived ? "&archived=true" : ""}${
          search ? `&search=${encodeURIComponent(search)}` : ""
        }`,
      ),
    refetchInterval: (query) => {
      const pending = query.state.data?.items.some(
        (c) =>
          c.preview &&
          (c.preview.status === "pending" ||
            c.preview.status === "processing"),
      );
      return pending ? 4000 : false;
    },
  });
}

/** Chat sidebar page size — small on purpose so the list doesn't fetch every
 *  chat up front; more pages load as the reader scrolls near the bottom. */
const CONVERSATIONS_PAGE_SIZE = 15;

/** Sidebar list, paged: starts with one page of `CONVERSATIONS_PAGE_SIZE`
 *  and fetches more only when `fetchNextPage` is called (on scroll). */
export function useConversationsInfinite(
  opts: { archived?: boolean; search?: string } = {},
) {
  const search = opts.search?.trim();
  const query = useInfiniteQuery({
    queryKey: [
      "conversations",
      "infinite",
      opts.archived ? "archived" : "active",
      search ?? "",
    ],
    queryFn: ({ pageParam }: { pageParam: string | null }) =>
      apiFetch<Paginated<ConversationDto>>(
        `/conversations?limit=${CONVERSATIONS_PAGE_SIZE}${opts.archived ? "&archived=true" : ""}${
          search ? `&search=${encodeURIComponent(search)}` : ""
        }${pageParam ? `&cursor=${pageParam}` : ""}`,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: (query) => {
      const pending = query.state.data?.pages.some((p) =>
        p.items.some(
          (c) =>
            c.preview &&
            (c.preview.status === "pending" ||
              c.preview.status === "processing"),
        ),
      );
      return pending ? 4000 : false;
    },
  });
  const items = useMemo(
    () => query.data?.pages.flatMap((p) => p.items) ?? [],
    [query.data],
  );
  return { ...query, items };
}

export function useConversation(id: string | null) {
  return useQuery({
    queryKey: ["conversation", id],
    queryFn: () => apiFetch<ConversationDto>(`/conversations/${id}`),
    enabled: Boolean(id),
  });
}

/** Mirrors the server ordering: pinned first, then most recently active. */
const sortConversations = (items: ConversationDto[]) =>
  [...items].sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );

type ConversationPage = Paginated<ConversationDto>;
type ConversationCache =
  | ConversationPage
  | InfiniteData<ConversationPage, string | null>;
type ConvoSnapshot = [readonly unknown[], ConversationCache | undefined][];

const isInfiniteConversationCache = (
  data: ConversationCache,
): data is InfiniteData<ConversationPage, string | null> =>
  "pages" in data && Array.isArray(data.pages);

const conversationItems = (data: ConversationCache) =>
  isInfiniteConversationCache(data)
    ? data.pages.flatMap((page) => page.items)
    : data.items;

/**
 * Apply an update inside one cached conversation list: strip `id` from every
 * page, then re-insert `patched` into the FIRST page when `insert` — matching
 * the server's ordering (a PATCH bumps updatedAt, so an edited chat floats
 * to the top of its list anyway). First-page insertion is also what lets a
 * chat visibly travel between the active and archived lists: gating on the
 * item already being present would just make it vanish until the refetch.
 */
const moveConversation = (
  data: ConversationCache,
  id: string,
  patched: ConversationDto | null,
  insert: boolean,
): ConversationCache => {
  const merge = (items: ConversationDto[], allowInsert: boolean) =>
    sortConversations([
      ...(patched && allowInsert ? [patched] : []),
      ...items.filter((c) => c.id !== id),
    ]);
  if (isInfiniteConversationCache(data)) {
    return {
      ...data,
      pages: data.pages.map((page, i) => ({
        ...page,
        items: merge(page.items, insert && i === 0),
      })),
    };
  }
  return { ...data, items: merge(data.items, insert) };
};

const conversationQueryShape = (key: readonly unknown[]) => {
  const infinite = key[1] === "infinite";
  return {
    archivedIndex: infinite ? 2 : 1,
    searchIndex: infinite ? 3 : 2,
  };
};

/** Snapshot + rollback helpers shared by the two optimistic mutations. */
const convoCaches = (qc: ReturnType<typeof useQueryClient>) =>
  qc.getQueriesData<ConversationCache>({
    queryKey: ["conversations"],
  }) as ConvoSnapshot;

const rollback = (
  qc: ReturnType<typeof useQueryClient>,
  snap?: ConvoSnapshot,
) => {
  for (const [key, data] of snap ?? []) qc.setQueryData(key, data);
};

/** Rename, pin, or archive a chat — one PATCH, applied optimistically. */
export function useUpdateConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: UpdateConversationRequest & { id: string }) =>
      apiFetch<ConversationDto>(`/conversations/${id}`, {
        method: "PATCH",
        json: body,
      }),
    onMutate: async ({ id, ...body }) => {
      await qc.cancelQueries({ queryKey: ["conversations"] });
      const prev = convoCaches(qc);
      // Find the conversation in whichever cached list holds it.
      let convo: ConversationDto | undefined;
      for (const [, data] of prev) {
        convo =
          convo ?? (data && conversationItems(data).find((c) => c.id === id));
      }
      if (!convo) return { prev };
      const patched = { ...convo, ...body };
      const targetArchived = body.archived ?? convo.archived;
      for (const [key, data] of prev) {
        if (!data) continue;
        const { archivedIndex, searchIndex } = conversationQueryShape(key);
        const isArchivedList = key[archivedIndex] === "archived";
        const isSearchList = Boolean(key[searchIndex]);
        const containsConversation = conversationItems(data).some(
          (c) => c.id === id,
        );
        // An archived-toggle moves the chat between the two lists. Search
        // results are only edited in place: a rename must not pull a chat into
        // a search it doesn't match.
        const insert = isSearchList
          ? containsConversation && targetArchived === isArchivedList
          : targetArchived === isArchivedList;
        qc.setQueryData(key, moveConversation(data, id, patched, insert));
      }
      return { prev };
    },
    onError: (_e, _v, ctx) => rollback(qc, ctx?.prev),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["conversations"] }),
  });
}

export function useDeleteConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<void>(`/conversations/${id}`, { method: "DELETE" }),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: ["conversations"] });
      const prev = convoCaches(qc);
      for (const [key, data] of prev) {
        if (!data) continue;
        qc.setQueryData(key, moveConversation(data, id, null, false));
      }
      return { prev };
    },
    onError: (_e, _v, ctx) => rollback(qc, ctx?.prev),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["conversations"] });
      qc.invalidateQueries({ queryKey: ["generations"] });
    },
  });
}

export function useShareGeneration() {
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<ShareLinkDto>(`/share/${id}`, { method: "POST" }),
  });
}

/** Public read-only link for a whole chat — the sidebar's share fallback for
 *  chats whose last turn isn't an image (they have no generation link). */
export function useShareConversation() {
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ token: string; url: string }>(`/share/conversation/${id}`, {
        method: "POST",
      }),
  });
}

export function useGenerationApprovals(
  generationId: string | null,
  enabled = true,
) {
  return useQuery({
    queryKey: ["approvals", generationId],
    enabled: !!generationId && enabled,
    queryFn: () =>
      apiFetch<{ items: ApprovalLinkDto[] }>(
        `/generations/${generationId}/approvals`,
      ),
    select: (d) => d.items,
  });
}

export function useCreateApprovalLink() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      generationId,
      ...body
    }: CreateApprovalLinkRequest & { generationId: string }) =>
      apiFetch<ApprovalLinkDto>(`/generations/${generationId}/approvals`, {
        method: "POST",
        json: body,
      }),
    onSuccess: (_d, v) =>
      qc.invalidateQueries({ queryKey: ["approvals", v.generationId] }),
  });
}

export function useRevokeApprovalLink() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      generationId,
      approvalId,
    }: {
      generationId: string;
      approvalId: string;
    }) =>
      apiFetch<void>(
        `/generations/${generationId}/approvals/${approvalId}`,
        { method: "DELETE" },
      ),
    onSuccess: (_d, v) =>
      qc.invalidateQueries({ queryKey: ["approvals", v.generationId] }),
  });
}

/* -------------------------------- documents ------------------------------- */

/** Documents attached to a conversation — powers the doc chips on reopened chats. */
export function useDocuments(conversationId: string | null) {
  return useQuery({
    queryKey: ["documents", conversationId],
    enabled: !!conversationId,
    queryFn: () =>
      apiFetch<{ items: DocumentDto[] }>(
        `/documents?conversationId=${conversationId}`,
      ),
    select: (d) => d.items.filter((doc) => doc.status !== "failed"),
  });
}

/** Render a text reply to PDF server-side; returns the file URL. */
export function useExportPdf() {
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ url: string }>(`/generations/${id}/pdf`, { method: "POST" }),
  });
}

/* -------------------------------- workspaces ------------------------------ */

export function useWorkspaces() {
  return useQuery({
    queryKey: ["workspaces"],
    queryFn: () => apiFetch<{ items: WorkspaceDto[] }>("/workspaces"),
    select: (d) => d.items,
  });
}

/** One workspace + its documents for the detail column. */
export function useWorkspace(id: string | null) {
  return useQuery({
    queryKey: ["workspace", id],
    enabled: !!id,
    queryFn: () => apiFetch<WorkspaceDetailDto>(`/workspaces/${id}`),
    refetchInterval: (query) =>
      query.state.data?.documents.some((doc) => doc.status === "processing")
        ? 2000
        : false,
  });
}

/** Documents living in a workspace (same shape as the conversation variant). */
export function useWorkspaceDocuments(workspaceId: string | null) {
  return useQuery({
    queryKey: ["documents", "ws", workspaceId],
    enabled: !!workspaceId,
    queryFn: () =>
      apiFetch<{ items: DocumentDto[] }>(
        `/documents?workspaceId=${workspaceId}`,
      ),
    select: (d) => d.items,
  });
}

export function useCreateWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) =>
      apiFetch<WorkspaceDto>("/workspaces", {
        method: "POST",
        json: { name },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["workspaces"] }),
  });
}

export function useRenameWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      apiFetch<WorkspaceDto>(`/workspaces/${id}`, {
        method: "PATCH",
        json: { name },
      }),
    onSuccess: (_d, { id }) => {
      qc.invalidateQueries({ queryKey: ["workspaces"] });
      qc.invalidateQueries({ queryKey: ["workspace", id] });
    },
  });
}

export function useDeleteWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<void>(`/workspaces/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["workspaces"] }),
  });
}

export function useDeleteDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<void>(`/documents/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["documents"] });
      qc.invalidateQueries({ queryKey: ["workspaces"] });
      qc.invalidateQueries({ queryKey: ["workspace"] });
    },
  });
}

/* --------------------------------- memory --------------------------------- */

export function useMemories() {
  return useQuery({
    queryKey: ["memories"],
    queryFn: () =>
      apiFetch<{ items: MemoryDto[]; enabled: boolean }>("/memories"),
  });
}

export function useSetMemoryEnabled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) =>
      apiFetch<{ enabled: boolean }>("/memories/settings", {
        method: "PATCH",
        json: { enabled },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["memories"] }),
  });
}

export function useClearMemories() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<void>("/memories", { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["memories"] }),
  });
}

export function useDeleteMemory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<void>(`/memories/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["memories"] }),
  });
}

/* --------------------------------- brands --------------------------------- */

export function useBrands() {
  return useQuery({
    queryKey: ["brands"],
    queryFn: () => apiFetch<{ items: BrandDto[] }>("/brands"),
    select: (d) => d.items,
    staleTime: 60_000,
  });
}

export function useCreateBrand() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateBrandRequest) =>
      apiFetch<BrandDto>("/brands", { method: "POST", json: body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["brands"] }),
  });
}

type BrandsCache = { items: BrandDto[] };

/** Apply an optimistic change to the cached brand list; returns the rollback snapshot. */
async function patchBrands(
  qc: ReturnType<typeof useQueryClient>,
  fn: (items: BrandDto[]) => BrandDto[],
) {
  await qc.cancelQueries({ queryKey: ["brands"] });
  const prev = qc.getQueryData<BrandsCache>(["brands"]);
  if (prev) qc.setQueryData<BrandsCache>(["brands"], { items: fn(prev.items) });
  return { prev };
}

function restoreBrands(
  qc: ReturnType<typeof useQueryClient>,
  ctx?: { prev?: BrandsCache },
) {
  if (ctx?.prev) qc.setQueryData<BrandsCache>(["brands"], ctx.prev);
}

export function useUpdateBrand() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: UpdateBrandRequest & { id: string }) =>
      apiFetch<BrandDto>(`/brands/${id}`, { method: "PATCH", json: body }),
    // Saved instantly in the UI; the server's copy (with the recomputed
    // snapshot) replaces it when it lands - no second round-trip to refetch.
    onMutate: ({ id, ...body }) =>
      patchBrands(qc, (items) =>
        items.map((b) => (b.id === id ? { ...b, ...body } : b)),
      ),
    onError: (_e, _v, ctx) => restoreBrands(qc, ctx),
    onSuccess: (saved) =>
      qc.setQueryData<BrandsCache>(["brands"], (cur) =>
        cur
          ? { items: cur.items.map((b) => (b.id === saved.id ? saved : b)) }
          : cur,
      ),
  });
}

export function useDeleteBrand() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<void>(`/brands/${id}`, { method: "DELETE" }),
    onMutate: (id) => patchBrands(qc, (items) => items.filter((b) => b.id !== id)),
    onError: (_e, _v, ctx) => restoreBrands(qc, ctx),
    onSettled: () => qc.invalidateQueries({ queryKey: ["brands"] }),
  });
}

export function useAddBrandAsset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      brandId,
      ...body
    }: CreateBrandAssetRequest & { brandId: string }) =>
      apiFetch<BrandAssetDto>(`/brands/${brandId}/assets`, {
        method: "POST",
        json: body,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["brands"] }),
  });
}

export function useUpdateBrandAsset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      brandId,
      assetId,
      ...body
    }: UpdateBrandAssetRequest & { brandId: string; assetId: string }) =>
      apiFetch<BrandAssetDto>(`/brands/${brandId}/assets/${assetId}`, {
        method: "PATCH",
        json: body,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["brands"] }),
  });
}

export function useDeleteBrandAsset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ brandId, assetId }: { brandId: string; assetId: string }) =>
      apiFetch<void>(`/brands/${brandId}/assets/${assetId}`, {
        method: "DELETE",
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["brands"] }),
  });
}

export function useGenerateBrandMascot() {
  return useMutation({
    mutationFn: ({
      brandId,
      ...body
    }: GenerateBrandMascotRequest & { brandId: string }) =>
      apiFetch<{ generationId: string; status: string }>(
        `/brands/${brandId}/mascot/generate`,
        { method: "POST", json: body },
      ),
  });
}

export function useUpsertBrandMascot() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      brandId,
      ...body
    }: UpsertBrandMascotRequest & { brandId: string }) =>
      apiFetch<BrandMascotDto>(`/brands/${brandId}/mascot`, {
        method: "PUT",
        json: body,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["brands"] }),
  });
}

export function useDeleteBrandMascot() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (brandId: string) =>
      apiFetch<void>(`/brands/${brandId}/mascot`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["brands"] }),
  });
}

/* ------------------------------- brand voice ------------------------------ */

export interface BrandVoiceInfo {
  voice: BrandVoiceDto | null;
  /** Languages with a verified enrollment script (server-reported). */
  languages: string[];
  /** Languages the saved voice can synthesize (server-reported). */
  speakLanguages: string[];
}

/**
 * Owner-only voice metadata. A workspace member (or missing voice service
 * permission) gets a 404 from the API — surfaced here as "no voice", which is
 * exactly what the UI should show.
 */
export function useBrandVoice(brandId: string | null) {
  return useQuery({
    queryKey: ["brand-voice", brandId],
    enabled: !!brandId,
    staleTime: 30_000,
    retry: false,
    queryFn: () =>
      apiFetch<BrandVoiceInfo>(`/brands/${brandId}/voice`).catch((e) => {
        if (e instanceof ApiRequestError && e.status === 404) {
          return { voice: null, languages: [], speakLanguages: [] };
        }
        throw e;
      }),
  });
}

export function useBrandVoiceScript(brandId: string | null, language: string | null) {
  return useQuery({
    queryKey: ["brand-voice-script", brandId, language],
    enabled: !!brandId && !!language,
    staleTime: 300_000,
    queryFn: () =>
      apiFetch<{ language: string; text: string }>(
        `/brands/${brandId}/voice/script?language=${encodeURIComponent(language!)}`,
      ),
  });
}

export function useSaveBrandVoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      brandId,
      ...fields
    }: {
      brandId: string;
      file: Blob;
      language: string;
      consentType: string;
    }) => {
      const form = new FormData();
      form.append("language", fields.language);
      form.append("consent", "true");
      form.append("consentType", fields.consentType);
      form.append("file", fields.file, "voice.wav");
      return apiFetch<BrandVoiceDto>(`/brands/${brandId}/voice`, {
        method: "POST",
        body: form,
      });
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["brand-voice", v.brandId] });
      qc.invalidateQueries({ queryKey: ["brands"] });
    },
  });
}

export function useDeleteBrandVoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (brandId: string) =>
      apiFetch<void>(`/brands/${brandId}/voice`, { method: "DELETE" }),
    onSuccess: (_d, brandId) => {
      qc.invalidateQueries({ queryKey: ["brand-voice", brandId] });
      qc.invalidateQueries({ queryKey: ["brands"] });
    },
  });
}

/** Documents in a brand's knowledge base; polls while any is still ingesting. */
export function useBrandDocuments(brandId: string | null) {
  return useQuery({
    queryKey: ["documents", "brand", brandId],
    enabled: !!brandId,
    queryFn: () =>
      apiFetch<{ items: DocumentDto[] }>(`/documents?brandId=${brandId}`),
    select: (d) => d.items,
    refetchInterval: (query) =>
      query.state.data?.items.some((doc) => doc.status === "processing")
        ? 2000
        : false,
  });
}

/* ---------------------------- social publishing --------------------------- */

const socialAccountsKey = (workspaceId: string | null) =>
  ["social", "accounts", workspaceId ?? "personal"] as const;

export function useSocialPlatforms() {
  return useQuery({
    queryKey: ["social", "platforms"],
    queryFn: () => apiFetch<SocialPlatformsDto>("/social/platforms"),
    staleTime: 60_000,
  });
}

/** Ranked publish-time suggestions for the chosen accounts (in the browser's time zone). */
export function useBestTimes(accountIds: string[], date: string | undefined, enabled: boolean) {
  const ids = [...accountIds].sort().join(",");
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return useQuery({
    queryKey: ["social-best-times", ids, timezone, date ?? null],
    enabled: enabled && ids.length > 0,
    staleTime: 5 * 60_000,
    queryFn: () =>
      apiFetch<{ items: BestTimeSlotDto[] }>(
        `/social/best-times?accountIds=${ids}&timezone=${encodeURIComponent(timezone)}${date ? `&date=${date}` : ""}`,
      ),
    select: (d) => d.items,
  });
}

/** Accounts usable in this scope: the workspace's shared ones plus the user's own. */
export function useSocialAccounts(workspaceId: string | null, enabled = true) {
  return useQuery({
    queryKey: socialAccountsKey(workspaceId),
    enabled,
    queryFn: () =>
      apiFetch<{ items: SocialAccountDto[] }>(
        `/social/accounts${workspaceId ? `?workspaceId=${workspaceId}` : ""}`,
      ),
    select: (d) => d.items,
  });
}

/**
 * Starts OAuth in a popup. The window is opened synchronously (popup blockers),
 * then sent to the provider URL. Closing it - or the return page broadcasting a
 * result - refreshes the account list. Falls back to a full-page redirect when
 * popups are blocked.
 */
export function useConnectSocial() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { platform: string; workspaceId: string | null }) => {
      const popup = openSocialConnectPopup();
      try {
        const { url } = await apiFetch<{ url: string }>(
          `/social/connect/${input.platform}${input.workspaceId ? `?workspaceId=${input.workspaceId}` : ""}`,
        );
        if (!popup) {
          window.location.assign(url);
          return;
        }
        popup.location.href = url;
        const timer = window.setInterval(() => {
          if (popup.closed) {
            window.clearInterval(timer);
            void qc.invalidateQueries({ queryKey: ["social", "accounts"] });
          }
        }, 800);
      } catch (e) {
        popup?.close();
        throw e;
      }
    },
  });
}

export function useDeleteSocialAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<void>(`/social/accounts/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["social"] }),
  });
}

export function useSocialPreview(generationId: string) {
  return useMutation({
    mutationFn: (body: SocialPreviewRequest) =>
      apiFetch<SocialPreviewsDto>(`/generations/${generationId}/social-preview`, {
        method: "POST",
        json: body,
      }),
  });
}

export function useCreateSocialPosts(generationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      posts: { accountId: string; content: SocialPostContent }[];
      /** Extra images, in order, to bundle into an Instagram/Facebook carousel. */
      additionalImages?: { generationId: string; index?: number }[];
      /** ISO instant; omit to post now. */
      scheduledFor?: string;
      /** Post despite a failed brand rule (recorded on the server). */
      complianceOverride?: boolean;
    }) =>
      apiFetch<{ items: SocialPostDto[] }>(`/generations/${generationId}/social-posts`, {
        method: "POST",
        json: input,
      }),
    onSuccess: (res) => {
      // Write the created rows straight into the cache instead of
      // invalidating - the response already has them, so the "Queued…"
      // status shows the instant the POST resolves instead of after a
      // second round-trip to re-fetch the list. The 2.5s refetchInterval
      // above still picks up later status changes (posting -> posted).
      qc.setQueryData<{ items: SocialPostDto[] }>(
        ["social", "posts", generationId],
        (old) => ({ items: [...(old?.items ?? []), ...res.items] }),
      );
      void qc.invalidateQueries({ queryKey: ["social", "calendar"] });
    },
  });
}

export function useSocialCalendar(from: Date, to: Date) {
  return useQuery({
    queryKey: ["social", "calendar", from.toISOString(), to.toISOString()],
    queryFn: () =>
      apiFetch<{ items: SocialCalendarItemDto[] }>(
        `/social/calendar?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`,
      ),
    select: (d) => d.items,
    refetchInterval: 30_000,
  });
}

export function usePostingWeek(platform: PostingPlatform, accountId: string | null, from: string) {
  return useQuery({
    queryKey: ["social", "posting", platform, accountId, from],
    // Keep the last week on screen while the next one loads.
    placeholderData: (previous) => previous,
    queryFn: () =>
      apiFetch<PostingWeekDto>(`/social/posting-tracker?platform=${platform}&from=${from}${accountId ? `&accountId=${accountId}` : ""}`),
    refetchInterval: 120_000,
  });
}

export function useSavePostingTracker() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: SavePostingTrackerRequest) =>
      apiFetch("/social/posting-tracker", { method: "PUT", json: body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["social", "posting"] }),
  });
}

export function useSocialPostAction() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ["social"] });
  return {
    reschedule: useMutation({
      mutationFn: (v: { id: string; scheduledFor: string }) =>
        apiFetch<SocialPostDto>(`/social-posts/${v.id}`, {
          method: "PATCH",
          json: { scheduledFor: v.scheduledFor },
        }),
      onSuccess: done,
    }),
    cancel: useMutation({
      mutationFn: (id: string) => apiFetch<void>(`/social-posts/${id}`, { method: "DELETE" }),
      onSuccess: done,
    }),
    postNow: useMutation({
      mutationFn: (id: string) =>
        apiFetch<SocialPostDto>(`/social-posts/${id}/publish-now`, { method: "POST" }),
      onSuccess: done,
    }),
    retry: useMutation({
      mutationFn: (id: string) =>
        apiFetch<SocialPostDto>(`/social-posts/${id}/retry`, { method: "POST" }),
      onSuccess: done,
    }),
  };
}

/** Polls every 2.5s while any post is pending/posting, then stops. */
export function useSocialPosts(generationId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["social", "posts", generationId],
    enabled,
    queryFn: () =>
      apiFetch<{ items: SocialPostDto[] }>(`/generations/${generationId}/social-posts`),
    select: (d) => d.items,
    refetchInterval: (query) =>
      query.state.data?.items.some(
        (p) => p.status === "pending" || p.status === "posting",
      )
        ? 2500
        : false,
  });
}

/* ------------------------------ campaign plans ----------------------------- */

export function useCampaignPlans(brandId: string | null) {
  return useQuery({
    queryKey: ["campaigns", brandId],
    enabled: !!brandId,
    queryFn: () =>
      apiFetch<{ items: CampaignPlanDto[] }>(
        `/campaigns?brandId=${encodeURIComponent(brandId!)}`,
      ),
    select: (d) => d.items,
    refetchInterval: (query) =>
      query.state.data?.items.some((plan) =>
        plan.posts.some(
          (post) =>
            post.status === "generating" ||
            (post.status === "scheduled" &&
              new Date(post.scheduledFor).getTime() <= Date.now() + 120_000),
        ),
      )
        ? 5000
        : false,
  });
}

export function useRetrySocialPost(generationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (postId: string) =>
      apiFetch<SocialPostDto>(`/social-posts/${postId}/retry`, { method: "POST" }),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ["social", "posts", generationId] }),
  });
}

/**
 * The OAuth return page lands on /?social=connected:{connector} or
 * /?social=error:{code}. This reads and strips that param, tells the opener
 * window (BroadcastChannel) and closes itself when it is the popup; the main
 * window also listens, shows the notice and refreshes accounts.
 */
export function useSocialConnectReturn() {
  const qc = useQueryClient();
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const describe = (result: string) => {
      const [kind, value = ""] = result.split(":");
      if (kind === "connected") {
        const names: Record<string, string> = {
          meta: "Facebook / Instagram",
          x: "X",
          youtube: "YouTube",
        };
        return { ok: true, text: `${names[value] ?? "Account"} connected` };
      }
      const errors: Record<string, string> = {
        access_denied: "Connection cancelled",
        invalid_state: "That connection link expired - try again",
        expired: "That connection link expired - try again",
        consumed: "That connection link was already used - try again",
        platform_mismatch: "Connection failed - try again",
        no_pages: "No Facebook Pages were found for that login",
        no_channel: "No YouTube channel was found on that Google account",
        no_refresh_token: "Google did not grant offline access - try again",
        forbidden: "Only the workspace owner can connect shared accounts",
        not_configured: "That platform is not configured on this server",
      };
      return { ok: false, text: errors[value] ?? "Couldn't connect the account" };
    };

    const show = (result: string) => {
      setNotice(describe(result));
      void qc.invalidateQueries({ queryKey: ["social", "accounts"] });
    };

    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(SOCIAL_CHANNEL);
      channel.onmessage = (e: MessageEvent<{ result?: string }>) => {
        if (typeof e.data?.result === "string") show(e.data.result);
      };
    } catch {
      // BroadcastChannel unavailable - the popup-closed poll still refreshes accounts.
    }

    const param = new URLSearchParams(window.location.search).get("social");
    if (param) {
      const url = new URL(window.location.href);
      url.searchParams.delete("social");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      channel?.postMessage({ result: param });
      if (window.name === SOCIAL_CONNECT_WINDOW) {
        window.close();
      } else {
        show(param);
      }
    }
    return () => channel?.close();
  }, [qc]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(t);
  }, [notice]);

  return notice;
}

export function useCreateCampaignPlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateCampaignPlanRequest) =>
      apiFetch<CampaignPlanDto>("/campaigns", {
        method: "POST",
        json: body,
      }),
    onSuccess: (plan) =>
      qc.invalidateQueries({ queryKey: ["campaigns", plan.brandId] }),
  });
}

export function useUpdateCampaignPlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      planId,
      ...body
    }: UpdateCampaignPlanRequest & { planId: string }) =>
      apiFetch<CampaignPlanDto>(`/campaigns/${planId}`, {
        method: "PATCH",
        json: body,
      }),
    onSuccess: (plan) =>
      qc.setQueryData<{ items: CampaignPlanDto[] }>(
        ["campaigns", plan.brandId],
        (cur) =>
          cur
            ? {
                items: cur.items.map((item) =>
                  item.id === plan.id ? plan : item,
                ),
              }
            : cur,
      ),
  });
}

export function useUpdateCampaignPost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      postId,
      ...body
    }: UpdateCampaignPostRequest & { postId: string }) =>
      apiFetch<CampaignPlanDto>(`/campaign-posts/${postId}`, {
        method: "PATCH",
        json: body,
      }),
    onSuccess: (plan) =>
      qc.setQueryData<{ items: CampaignPlanDto[] }>(
        ["campaigns", plan.brandId],
        (cur) =>
          cur
            ? {
                items: cur.items.map((item) =>
                  item.id === plan.id ? plan : item,
                ),
              }
            : cur,
      ),
  });
}

/* ------------------------- holidays and AI calendar ------------------------ */

const localYmd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function useHolidays(from: Date, to: Date) {
  const f = localYmd(from);
  const t = localYmd(to);
  return useQuery({
    queryKey: ["social", "holidays", f, t],
    queryFn: () => apiFetch<{ items: HolidayDto[] }>(`/social/holidays?from=${f}&to=${t}`),
    select: (d) => d.items,
    staleTime: 3_600_000,
  });
}

/** Proposed/generating/awaiting-approval campaign posts on their publish dates. */
export function useCalendarPlan(from: Date, to: Date) {
  return useQuery({
    queryKey: ["social", "calendar-plan", from.toISOString(), to.toISOString()],
    queryFn: () =>
      apiFetch<{ items: CalendarPlanItemDto[] }>(
        `/social/calendar-plan?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`,
      ),
    select: (d) => d.items,
    refetchInterval: (query) =>
      query.state.data?.items.some((p) => p.status === "generating" || p.status === "scheduled" && p.planStatus === "active")
        ? 5000
        : 30_000,
  });
}

export function useCreateDayPost() {
  return useMutation({
    mutationFn: (body: CalendarDayPostRequest) =>
      apiFetch<CalendarDayPostDto>("/social/calendar/day-post", { method: "POST", json: body }),
  });
}

export function useFillCalendar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CalendarFillRequest) =>
      apiFetch<{ planId: string; posts: number }>("/social/calendar/fill", { method: "POST", json: body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["social"] }),
  });
}

export function useCalendarPlanActions() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ["social"] });
  return {
    generateAll: useMutation({
      mutationFn: (planId: string) =>
        apiFetch<CampaignPlanDto>(`/campaigns/${planId}`, { method: "PATCH", json: { action: "generate_all" } }),
      onSuccess: done,
    }),
    postAction: useMutation({
      mutationFn: (v: { postId: string; action: UpdateCampaignPostRequest["action"] }) =>
        apiFetch<CampaignPlanDto>(`/campaign-posts/${v.postId}`, { method: "PATCH", json: { action: v.action } }),
      onSuccess: done,
    }),
  };
}

/** Regenerate a planned post's image from feedback; the post relinks to the new image. */
export function useRegenerateCampaignPost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { postId: string; comment: string }) =>
      apiFetch<{ generationId: string }>(`/social/calendar/posts/${v.postId}/regenerate`, {
        method: "POST",
        json: { comment: v.comment },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["usage"] });
      return qc.invalidateQueries({ queryKey: ["social"] });
    },
  });
}

/** "Approve for socials": parks a finished image on the calendar (on its creation day) until scheduled. */
export function useApproveForCalendar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (generationId: string) =>
      apiFetch<{ postId: string; publishAt: string }>(`/generations/${generationId}/calendar-approve`, {
        method: "POST",
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["social"] }),
  });
}
