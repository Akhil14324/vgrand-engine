"use client";

import { CrmReminderBell } from "@/components/crm/reminders";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Archive,
  ArchiveRestore,
  Brain,
  Check,
  ChevronDown,
  Layers,
  ImageIcon,
  LayoutGrid,
  Loader2,
  Store,
  LogOut,
  MoreHorizontal,
  CalendarDays,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Search,
  Settings,
  Share2,
  Sparkles,
  SquarePen,
  Trash2,
  X,
  type LucideIcon,
  Bell,
  Plug,
} from "lucide-react";
import type { ConversationDto } from "@catgpt/types";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useStudio } from "@/lib/store";
import { THEME_ICONS } from "@/lib/theme-icons";
import {
  useConversationsInfinite,
  useDeleteConversation,
  useShareConversation,
  useShareGeneration,
  useThemes,
  useUpdateConversation,
} from "@/lib/hooks";
import { ImageUsage } from "@/components/image-usage";
import { BrandSwitcher } from "@/components/brand-switcher";
import { NAV_GROUPS, NAV_ITEMS, type NavGroup } from "@/lib/nav";
import { InstallButton } from "@/components/pwa";
import { ThemeToggle } from "@/components/theme-toggle";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";

function ThemeIcon({ name }: { name: string | null }) {
  const Icon = (name && THEME_ICONS[name]) || Sparkles;
  return <Icon className="h-3.5 w-3.5" />;
}

/** Desktop column wrapper. The same content renders inside the mobile drawer. */
export function Sidebar() {
  const collapsed = useStudio((s) => s.sidebarCollapsed);
  return (
    <aside
      className={cn(
        "hidden w-[280px] shrink-0 border-r border-sidebar bg-sidebar md:block",
        collapsed && "md:hidden",
      )}
    >
      <SidebarContent />
    </aside>
  );
}

export function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { user, signOut } = useAuth();
  const {
    armTheme,
    armedTheme,
    activeConversationId,
    openConversation,
    startNewChat,
    toggleSidebar,
  } = useStudio();
  const { data: themes } = useThemes();
  const [search, setSearch] = useState("");
  const [themesOpen, setThemesOpen] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  // Server-side search — matches title AND generation contents inside chats.
  const deferredSearch = useDeferredValue(search.trim());
  const {
    items: filteredChats,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useConversationsInfinite({
    search: deferredSearch || undefined,
  });

  const q = search.trim().toLowerCase();

  // ChatGPT-style grouping: pinned float into their own section, the rest
  // bucket by recency. All derived from updatedAt — nothing hardcoded.
  const pinnedChats = useMemo(
    () => filteredChats.filter((c) => c.pinned),
    [filteredChats],
  );
  const chatGroups = useMemo(
    () => groupChatsByRecency(filteredChats.filter((c) => !c.pinned)),
    [filteredChats],
  );

  const newChat = () => {
    startNewChat();
    onNavigate?.();
  };

  // Load the next page of chats only once the sentinel below the list
  // scrolls into view — keeps the sidebar from ever fetching every chat.
  const loadMoreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && hasNextPage && !isFetchingNextPage) {
          void fetchNextPage();
        }
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  return (
    <div className="flex h-full min-h-0 flex-col text-sidebar-foreground">
      {/* Header — wordmark + search */}
      <div className="flex items-center justify-between px-3 pb-1 pt-3">
        <Link
          href="/"
          onClick={onNavigate}
          aria-label="CatGPT home"
          className="flex items-center gap-2"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/catgpt-paw.png"
            alt="CatGPT"
            className="h-9 w-auto rounded-lg bg-white object-contain px-1.5 py-0.5"
          />
          <span className="font-display text-lg font-semibold tracking-tight">
            CatGPT
          </span>
        </Link>
        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground"
            onClick={() => {
              // In the mobile drawer this button just closes the drawer;
              // on desktop it collapses the column.
              if (onNavigate) onNavigate();
              else toggleSidebar();
            }}
            aria-label="Close sidebar"
          >
            <PanelLeftClose />
          </Button>
        </div>
      </div>

      <div className="px-3 pb-1 pt-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search chats"
            aria-label="Search chats"
            className="h-9 rounded-lg border-transparent bg-accent/50 pl-8 text-sm placeholder:text-muted-foreground/70 focus-visible:bg-accent"
          />
        </div>
      </div>

      <BrandSwitcher />

      {/* Primary nav */}
      {/* Scrolls on its own: with Brand Engine open this block is taller than a
          laptop screen, and everything above the chat list used to be clipped. */}
      <nav className="flex min-h-0 shrink flex-col gap-0.5 overflow-y-auto overscroll-contain px-2 pt-1">
        <NavRow icon={SquarePen} label="New chat" onClick={newChat} />
        {NAV_ITEMS.map((item, i) => (
          <div key={item.href} className="contents">
            {item.group && item.group !== NAV_ITEMS[i - 1]?.group && <SectionLabel label={item.group} />}
            <NavRow icon={item.icon} label={item.label} href={item.href} onNavigate={onNavigate} />
          </div>
        ))}
        {NAV_GROUPS.map((group) => (
          <NavGroupRow key={group.label} group={group} onNavigate={onNavigate} />
        ))}
        <button
          onClick={() => setThemesOpen((v) => !v)}
          className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-sm transition-colors hover:bg-accent"
        >
          <Layers className="h-4 w-4 text-muted-foreground" />
          <span className="flex-1 text-left">Themes</span>
          <ChevronDown
            className={cn(
              "h-3.5 w-3.5 text-muted-foreground transition-transform",
              themesOpen && "rotate-180",
            )}
          />
        </button>
        {themesOpen && (
          <div className="flex flex-wrap gap-1.5 px-2.5 pb-1 pt-1">
            {(themes ?? []).map((t) => (
              <button
                key={t.id}
                onClick={() => {
                  armTheme(t);
                  onNavigate?.();
                }}
                title={t.description ?? t.label}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors",
                  armedTheme?.id === t.id
                    ? "border-primary/60 bg-primary/15 text-primary"
                    : "border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                <ThemeIcon name={t.icon} />/{t.slug}
              </button>
            ))}
            {themes?.length === 0 && (
              <p className="px-1 text-xs text-muted-foreground">
                No themes yet — seed them in packages/db.
              </p>
            )}
          </div>
        )}
      </nav>

      {/* Sections — mirrors ChatGPT's Pinned / date-grouped stacking */}
      <ScrollArea className="min-h-[7rem] flex-1">
        {pinnedChats.length > 0 && (
          <>
            <SectionLabel icon={Pin} label="Pinned" />
            <ChatList
              items={pinnedChats}
              activeId={activeConversationId}
              onNavigate={onNavigate}
            />
          </>
        )}
        {chatGroups.map((group) => (
          <div key={group.label}>
            <SectionLabel label={group.label} />
            <ChatList
              items={group.items}
              activeId={activeConversationId}
              onNavigate={onNavigate}
            />
          </div>
        ))}
        {filteredChats.length === 0 && (
          <p className="px-5 py-4 text-xs text-muted-foreground">
            {q ? "No chats match." : "Your conversations appear here."}
          </p>
        )}
        {/* Sentinel — loads the next page of chats once it scrolls into
            view, so the sidebar never fetches the full chat history up front. */}
        {hasNextPage && (
          <div ref={loadMoreRef} className="flex justify-center py-2">
            {isFetchingNextPage && (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
            )}
          </div>
        )}
        {/* Archived chats — hidden like ChatGPT until expanded */}
        <button
          onClick={() => setArchivedOpen((v) => !v)}
          className="mx-2 mt-1 flex items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Archive className="h-3 w-3" />
          <span className="flex-1 text-left">Archived</span>
          <ChevronDown
            className={cn(
              "h-3 w-3 transition-transform",
              archivedOpen && "rotate-180",
            )}
          />
        </button>
        {archivedOpen && (
          <ArchivedChats
            onNavigate={onNavigate}
            activeId={activeConversationId}
          />
        )}

        <div className="h-4" />
      </ScrollArea>

      {/* Footer — user row, like ChatGPT's account row */}
      <div className="flex items-center gap-2.5 border-t border-sidebar px-3 py-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
          {(user?.name ?? user?.email ?? "?").slice(0, 1).toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm">{user?.name ?? user?.email}</p>
          <ImageUsage />
        </div>
        <CrmReminderBell />
        <InstallButton />
        <ThemeToggle />
        <SettingsMenu onNavigate={onNavigate} />
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-muted-foreground"
          onClick={() => signOut()}
          aria-label="Sign out"
        >
          <LogOut />
        </Button>
      </div>
    </div>
  );
}

/** Account settings: legal pages plus a confirmed route to the data-deletion request page. */
function SettingsMenu({ onNavigate }: { onNavigate?: () => void }) {
  const router = useRouter();
  const setMemoryDialogOpen = useStudio((s) => s.setMemoryDialogOpen);
  const { user } = useAuth();
  const access = useQuery({
    queryKey: ["integrations", "access"],
    enabled: !!user,
    staleTime: 10 * 60_000,
    queryFn: () => apiFetch<{ admin: boolean }>("/integrations/access"),
  });
  const go = (href: string) => {
    onNavigate?.();
    router.push(href);
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-muted-foreground"
          aria-label="Settings"
        >
          <Settings />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => {
            onNavigate?.();
            setMemoryDialogOpen(true);
          }}>
          <Brain className="mr-2 h-3.5 w-3.5" />
          Manage memory
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => go("/notifications?tab=settings")}>
          <Bell className="mr-2 h-3.5 w-3.5" />
          Notifications
        </DropdownMenuItem>
        {access.data?.admin && (
          <DropdownMenuItem onClick={() => go("/integrations")}>
            <Plug className="mr-2 h-3.5 w-3.5" />
            Integrations
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => go("/privacy")}>Privacy Policy</DropdownMenuItem>
        <DropdownMenuItem onClick={() => go("/terms")}>Terms of Service</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-destructive focus:text-destructive"
          onClick={() => {
            if (
              window.confirm(
                "Request deletion of your data?\n\nThis opens the data deletion page, where you can email a request to delete your account and everything associated with it. Nothing is deleted until you send that request.",
              )
            ) {
              go("/data-deletion");
            }
          }}
        >
          Delete my data…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function NavRow({
  icon: Icon,
  label,
  onClick,
  href,
  onNavigate,
}: {
  icon: LucideIcon;
  label: string;
  onClick?: () => void;
  href?: string;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const cls = cn(
    "flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-sm transition-colors hover:bg-accent",
    href && pathname.startsWith(href) && "bg-accent font-medium",
  );
  if (href) {
    return (
      <Link href={href} onClick={onNavigate} className={cls}>
        <Icon className="h-4 w-4 text-muted-foreground" />
        {label}
      </Link>
    );
  }
  return (
    <button onClick={onClick} className={cls}>
      <Icon className="h-4 w-4 text-muted-foreground" />
      {label}
    </button>
  );
}

/** Collapsible nav section (e.g. Brand Engine). Opens itself when the
 *  current route is one of its children. */
function NavGroupRow({
  group,
  onNavigate,
}: {
  group: NavGroup;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(() =>
    group.items.some((item) => pathname.startsWith(item.href)),
  );
  const active = group.items.some((item) => pathname.startsWith(item.href));
  const GroupIcon = group.icon;
  return (
    <div>
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={cn(
          "flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-sm transition-colors hover:bg-accent",
          active && "font-medium",
        )}
      >
        <GroupIcon className="h-4 w-4 text-muted-foreground" />
        <span className="flex-1 text-left">{group.label}</span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <div className="ml-4 mt-0.5 flex flex-col gap-0.5 border-l border-border pl-2">
          {group.items.map((item) => (
            <NavRow
              key={item.href}
              icon={item.icon}
              label={item.label}
              href={item.href}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function SectionLabel({
  icon: Icon,
  label,
}: {
  icon?: LucideIcon;
  label: string;
}) {
  return (
    <div className="flex items-center gap-1.5 px-4 pb-1.5 pt-5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80">
      {Icon && <Icon className="h-3 w-3" />}
      {label}
    </div>
  );
}

/** Buckets chats into Today / Yesterday / Previous 7 days / Older. */
function groupChatsByRecency(items: ConversationDto[]) {
  const DAY = 86_400_000;
  const now = new Date();
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const groups = [
    { label: "Today", items: [] as ConversationDto[] },
    { label: "Yesterday", items: [] as ConversationDto[] },
    { label: "Previous 7 days", items: [] as ConversationDto[] },
    { label: "Older", items: [] as ConversationDto[] },
  ];
  for (const c of items) {
    const t = new Date(c.updatedAt).getTime();
    if (t >= startOfToday) groups[0]!.items.push(c);
    else if (t >= startOfToday - DAY) groups[1]!.items.push(c);
    else if (t >= startOfToday - 7 * DAY) groups[2]!.items.push(c);
    else groups[3]!.items.push(c);
  }
  return groups.filter((g) => g.items.length > 0);
}

function ChatList({
  items,
  activeId,
  onNavigate,
}: {
  items: ConversationDto[];
  activeId: string | null;
  onNavigate?: () => void;
}) {
  const { openConversation } = useStudio();
  return (
    <div className="flex flex-col gap-0.5 px-2">
      {items.map((c) => (
        <ChatRow
          key={c.id}
          conversation={c}
          active={activeId === c.id}
          onClick={() => {
            openConversation(c.id);
            onNavigate?.();
          }}
        />
      ))}
    </div>
  );
}

function ChatRow({
  conversation,
  active,
  onClick,
}: {
  conversation: ConversationDto;
  active: boolean;
  onClick: () => void;
}) {
  const { startNewChat } = useStudio();
  const update = useUpdateConversation();
  const del = useDeleteConversation();
  const share = useShareGeneration();
  const shareConvo = useShareConversation();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(conversation.title);
  const [copied, setCopied] = useState(false);

  const copyShareLink = () => {
    const onSuccess = (link: { url: string }) => {
      void navigator.clipboard.writeText(link.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    };
    const genId = conversation.preview?.id;
    // Image turns get the single-image share page; everything else shares the
    // whole chat — otherwise Share was silently dead on text chats.
    if (conversation.preview?.imageUrl && genId) {
      share.mutate(genId, { onSuccess });
    } else {
      shareConvo.mutate(conversation.id, { onSuccess });
    }
  };

  const commit = () => {
    setEditing(false);
    const t = title.trim();
    if (t && t !== conversation.title) {
      update.mutate({ id: conversation.id, title: t });
    } else {
      setTitle(conversation.title);
    }
  };

  return (
    <div
      className={cn(
        "group flex w-full items-center gap-1 rounded-lg px-3 py-2.5 transition-colors",
        active ? "bg-accent" : "hover:bg-accent/60",
      )}
    >
      <button
        onClick={onClick}
        className="flex min-w-0 flex-1 items-center text-left"
      >
        <div className="min-w-0 flex-1">
          {editing ? (
            <input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") commit();
                if (e.key === "Escape") {
                  setTitle(conversation.title);
                  setEditing(false);
                }
              }}
              onBlur={commit}
              onClick={(e) => e.stopPropagation()}
              className="w-full rounded border bg-background px-1 py-0.5 text-sm outline-none focus:ring-1 focus:ring-ring"
            />
          ) : (
            <p
              className="truncate text-sm leading-snug"
              title={conversation.title}
            >
              {conversation.title}
              {conversation.pinned && (
                <Pin className="ml-1 inline h-3 w-3 rotate-45 align-[-1px] text-muted-foreground" />
              )}
            </p>
          )}
        </div>
      </button>
      <div
        className={cn(
          "flex shrink-0 items-center gap-0.5 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100",
          active && "md:opacity-100",
        )}
      >
        {editing ? (
          <>
            <button
              onClick={commit}
              aria-label="Save title"
              className="rounded p-1 hover:bg-accent"
            >
              <Check className="h-3 w-3 text-primary" />
            </button>
            <button
              onClick={() => {
                setTitle(conversation.title);
                setEditing(false);
              }}
              aria-label="Cancel rename"
              className="rounded p-1 hover:bg-accent"
            >
              <X className="h-3 w-3 text-muted-foreground" />
            </button>
          </>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                aria-label="Chat options"
                className="rounded p-1 hover:bg-accent"
                onClick={(e) => e.stopPropagation()}
              >
                {copied ? (
                  <Check className="h-4 w-4 text-primary" />
                ) : (
                  <MoreHorizontal className="h-4 w-4 text-muted-foreground" />
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="right" className="w-44">
              <DropdownMenuItem onClick={copyShareLink}>
                <Share2 className="mr-2 h-3.5 w-3.5" />
                Share
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setTitle(conversation.title);
                  setEditing(true);
                }}
              >
                <Pencil className="mr-2 h-3.5 w-3.5" />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() =>
                  update.mutate({
                    id: conversation.id,
                    pinned: !conversation.pinned,
                  })
                }
              >
                {conversation.pinned ? (
                  <PinOff className="mr-2 h-3.5 w-3.5" />
                ) : (
                  <Pin className="mr-2 h-3.5 w-3.5" />
                )}
                {conversation.pinned ? "Unpin" : "Pin"}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() =>
                  update.mutate({
                    id: conversation.id,
                    archived: !conversation.archived,
                  })
                }
              >
                {conversation.archived ? (
                  <ArchiveRestore className="mr-2 h-3.5 w-3.5" />
                ) : (
                  <Archive className="mr-2 h-3.5 w-3.5" />
                )}
                {conversation.archived ? "Unarchive" : "Archive"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onClick={() => {
                  del.mutate(conversation.id);
                  if (active) startNewChat();
                }}
              >
                <Trash2 className="mr-2 h-3.5 w-3.5" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}

/** Collapsed-by-default archived chats list. */
function ArchivedChats({
  onNavigate,
  activeId,
}: {
  onNavigate?: () => void;
  activeId: string | null;
}) {
  const { items } = useConversationsInfinite({ archived: true });
  if (items.length === 0) {
    return (
      <p className="px-5 py-2 text-xs text-muted-foreground">
        No archived chats.
      </p>
    );
  }
  return (
    <ChatList items={items} activeId={activeId} onNavigate={onNavigate} />
  );
}
