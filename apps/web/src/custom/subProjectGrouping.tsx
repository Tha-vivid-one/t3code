import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ProjectIconColor } from "@t3tools/contracts";
import { ChevronDownIcon, FolderIcon, FolderOpenIcon } from "lucide-react";
import { useGT } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { deriveProjectIdentity } from "../projectIdentity";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import {
  resolveExternalFolderDot,
  type ExternalStatusMap,
  type SubProjectsByRoot,
} from "./externalSessionStatus";

export interface VisualAccentStyle {
  readonly railBorder: string;
  readonly headerBg: string;
  readonly accentBar: string;
  readonly badgeBg: string;
  readonly iconColor: string;
  readonly dotBg: string;
}

const ACCENT_PALETTE: Record<ProjectIconColor, VisualAccentStyle> = {
  gray: {
    railBorder: "border-zinc-500/35",
    headerBg: "bg-zinc-500/8 hover:bg-zinc-500/14",
    accentBar: "bg-zinc-400/75",
    badgeBg: "bg-zinc-500/15 text-zinc-700 dark:text-zinc-300",
    iconColor: "text-zinc-500 dark:text-zinc-400",
    dotBg: "bg-zinc-400",
  },
  red: {
    railBorder: "border-red-500/35",
    headerBg: "bg-red-500/8 hover:bg-red-500/14",
    accentBar: "bg-red-500/80",
    badgeBg: "bg-red-500/15 text-red-700 dark:text-red-300",
    iconColor: "text-red-500 dark:text-red-400",
    dotBg: "bg-red-500",
  },
  orange: {
    railBorder: "border-orange-500/35",
    headerBg: "bg-orange-500/8 hover:bg-orange-500/14",
    accentBar: "bg-orange-500/80",
    badgeBg: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
    iconColor: "text-orange-500 dark:text-orange-400",
    dotBg: "bg-orange-500",
  },
  amber: {
    railBorder: "border-amber-500/35",
    headerBg: "bg-amber-500/8 hover:bg-amber-500/14",
    accentBar: "bg-amber-500/80",
    badgeBg: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
    iconColor: "text-amber-500 dark:text-amber-400",
    dotBg: "bg-amber-500",
  },
  yellow: {
    railBorder: "border-yellow-500/35",
    headerBg: "bg-yellow-500/8 hover:bg-yellow-500/14",
    accentBar: "bg-yellow-500/80",
    badgeBg: "bg-yellow-500/15 text-yellow-700 dark:text-yellow-300",
    iconColor: "text-yellow-500 dark:text-yellow-400",
    dotBg: "bg-yellow-500",
  },
  lime: {
    railBorder: "border-lime-500/35",
    headerBg: "bg-lime-500/8 hover:bg-lime-500/14",
    accentBar: "bg-lime-500/80",
    badgeBg: "bg-lime-500/15 text-lime-700 dark:text-lime-300",
    iconColor: "text-lime-500 dark:text-lime-400",
    dotBg: "bg-lime-500",
  },
  green: {
    railBorder: "border-green-500/35",
    headerBg: "bg-green-500/8 hover:bg-green-500/14",
    accentBar: "bg-green-500/80",
    badgeBg: "bg-green-500/15 text-green-700 dark:text-green-300",
    iconColor: "text-green-500 dark:text-green-400",
    dotBg: "bg-green-500",
  },
  emerald: {
    railBorder: "border-emerald-500/35",
    headerBg: "bg-emerald-500/8 hover:bg-emerald-500/14",
    accentBar: "bg-emerald-500/80",
    badgeBg: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
    iconColor: "text-emerald-500 dark:text-emerald-400",
    dotBg: "bg-emerald-500",
  },
  teal: {
    railBorder: "border-teal-500/35",
    headerBg: "bg-teal-500/8 hover:bg-teal-500/14",
    accentBar: "bg-teal-500/80",
    badgeBg: "bg-teal-500/15 text-teal-700 dark:text-teal-300",
    iconColor: "text-teal-500 dark:text-teal-400",
    dotBg: "bg-teal-500",
  },
  cyan: {
    railBorder: "border-cyan-500/35",
    headerBg: "bg-cyan-500/8 hover:bg-cyan-500/14",
    accentBar: "bg-cyan-500/80",
    badgeBg: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300",
    iconColor: "text-cyan-500 dark:text-cyan-400",
    dotBg: "bg-cyan-500",
  },
  sky: {
    railBorder: "border-sky-500/35",
    headerBg: "bg-sky-500/8 hover:bg-sky-500/14",
    accentBar: "bg-sky-500/80",
    badgeBg: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
    iconColor: "text-sky-500 dark:text-sky-400",
    dotBg: "bg-sky-500",
  },
  blue: {
    railBorder: "border-blue-500/35",
    headerBg: "bg-blue-500/8 hover:bg-blue-500/14",
    accentBar: "bg-blue-500/80",
    badgeBg: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
    iconColor: "text-blue-500 dark:text-blue-400",
    dotBg: "bg-blue-500",
  },
  indigo: {
    railBorder: "border-indigo-500/35",
    headerBg: "bg-indigo-500/8 hover:bg-indigo-500/14",
    accentBar: "bg-indigo-500/80",
    badgeBg: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
    iconColor: "text-indigo-500 dark:text-indigo-400",
    dotBg: "bg-indigo-500",
  },
  violet: {
    railBorder: "border-violet-500/35",
    headerBg: "bg-violet-500/8 hover:bg-violet-500/14",
    accentBar: "bg-violet-500/80",
    badgeBg: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
    iconColor: "text-violet-500 dark:text-violet-400",
    dotBg: "bg-violet-500",
  },
  purple: {
    railBorder: "border-purple-500/35",
    headerBg: "bg-purple-500/8 hover:bg-purple-500/14",
    accentBar: "bg-purple-500/80",
    badgeBg: "bg-purple-500/15 text-purple-700 dark:text-purple-300",
    iconColor: "text-purple-500 dark:text-purple-400",
    dotBg: "bg-purple-500",
  },
  fuchsia: {
    railBorder: "border-fuchsia-500/35",
    headerBg: "bg-fuchsia-500/8 hover:bg-fuchsia-500/14",
    accentBar: "bg-fuchsia-500/80",
    badgeBg: "bg-fuchsia-500/15 text-fuchsia-700 dark:text-fuchsia-300",
    iconColor: "text-fuchsia-500 dark:text-fuchsia-400",
    dotBg: "bg-fuchsia-500",
  },
  pink: {
    railBorder: "border-pink-500/35",
    headerBg: "bg-pink-500/8 hover:bg-pink-500/14",
    accentBar: "bg-pink-500/80",
    badgeBg: "bg-pink-500/15 text-pink-700 dark:text-pink-300",
    iconColor: "text-pink-500 dark:text-pink-400",
    dotBg: "bg-pink-500",
  },
  rose: {
    railBorder: "border-rose-500/35",
    headerBg: "bg-rose-500/8 hover:bg-rose-500/14",
    accentBar: "bg-rose-500/80",
    badgeBg: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
    iconColor: "text-rose-500 dark:text-rose-400",
    dotBg: "bg-rose-500",
  },
};

const SUB_PROJECT_COLORS: ReadonlyArray<ProjectIconColor> = [
  "violet",
  "sky",
  "emerald",
  "amber",
  "rose",
  "cyan",
  "orange",
  "indigo",
  "teal",
  "pink",
  "lime",
  "fuchsia",
];

export function resolveProjectVisualAccent(group: SidebarProjectSnapshot): VisualAccentStyle {
  const icon = group.projectIcon;
  const explicitColor =
    icon && (icon.kind === "monogram" || icon.kind === "lucide") ? icon.color : null;
  const color = explicitColor ?? deriveProjectIdentity(group.displayName).color;
  return ACCENT_PALETTE[color];
}

export function resolveSubProjectVisualAccent(key: string): VisualAccentStyle {
  if (key === "__general__") return ACCENT_PALETTE.gray;
  let hash = 0;
  for (const ch of key) {
    hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) % SUB_PROJECT_COLORS.length;
  }
  const color = SUB_PROJECT_COLORS[Math.abs(hash) % SUB_PROJECT_COLORS.length] ?? "violet";
  return ACCENT_PALETTE[color];
}

export interface FolderLiveSummary {
  readonly workingCount: number;
  readonly inputCount: number;
  readonly unreadCount: number;
}

export function summarizeFolderLiveStatus(
  threads: ReadonlyArray<
    Pick<
      EnvironmentThreadShell,
      "id" | "latestRun" | "hasPendingApprovals" | "hasPendingUserInput"
    > & { readonly lastVisitedAt?: string | null | undefined }
  >,
  externalStatusMap: ExternalStatusMap,
): FolderLiveSummary {
  let workingCount = 0;
  let inputCount = 0;
  let unreadCount = 0;
  for (const thread of threads) {
    const ext = externalStatusMap[thread.id];
    const hasNativeInput = thread.hasPendingApprovals || thread.hasPendingUserInput;
    const isNativeWorking =
      thread.latestRun?.status === "running" || thread.latestRun?.status === "starting";
    if (hasNativeInput || ext?.state === "input") {
      inputCount += 1;
    } else if (isNativeWorking || ext?.state === "working") {
      workingCount += 1;
    } else if (ext?.state === "waiting" && ext.lastAssistantAt) {
      const visitedMs = thread.lastVisitedAt ? Date.parse(thread.lastVisitedAt) : 0;
      const assistantMs = Date.parse(ext.lastAssistantAt);
      if (assistantMs > visitedMs) {
        unreadCount += 1;
      }
    }
  }
  return { workingCount, inputCount, unreadCount };
}

function normalizeWorkspaceForHierarchy(root: string): string {
  const trimmed = root.replace(/\/+$/, "");
  // Keep Valt's symlink alias aligned with Hashcash/Valt so sibling repos visually group together
  return trimmed
    .replace("/Documents/01 Projects/Valt/", "/Documents/Projects/Hashcash/Valt/")
    .toLowerCase();
}

export interface HierarchicalFolderEntry<T extends { readonly group: SidebarProjectSnapshot }> {
  readonly folder: T;
  readonly nestDepth: number;
}

/**
 * Re-orders project folders so nested workspace sub-projects (e.g. `Hashcash/Valt/*` under
 * `Hashcash` or `Valt`) appear directly below their parent folder with a visual indent depth.
 */
export function orderProjectFoldersHierarchically<
  T extends { readonly group: SidebarProjectSnapshot },
>(folders: ReadonlyArray<T>): ReadonlyArray<HierarchicalFolderEntry<T>> {
  if (folders.length <= 1) {
    return folders.map((folder) => ({ folder, nestDepth: 0 }));
  }

  const rootByIndex = folders.map((f) =>
    normalizeWorkspaceForHierarchy(
      f.group.memberProjects[0]?.workspaceRoot ?? f.group.workspaceRoot,
    ),
  );

  // For each folder, find its deepest visible ancestor folder
  const parentIndexByChild = new Map<number, number>();
  const childrenByParent = new Map<number, number[]>();

  for (let i = 0; i < folders.length; i += 1) {
    const childRoot = rootByIndex[i]!;
    if (!childRoot) continue;
    let bestParent = -1;
    let bestLen = 0;
    for (let j = 0; j < folders.length; j += 1) {
      if (i === j) continue;
      const candRoot = rootByIndex[j]!;
      if (!candRoot || candRoot.length >= childRoot.length) continue;
      if (childRoot.startsWith(`${candRoot}/`) && candRoot.length > bestLen) {
        bestParent = j;
        bestLen = candRoot.length;
      }
    }
    if (bestParent >= 0) {
      parentIndexByChild.set(i, bestParent);
      const list = childrenByParent.get(bestParent) ?? [];
      list.push(i);
      childrenByParent.set(bestParent, list);
    }
  }

  if (parentIndexByChild.size === 0) {
    return folders.map((folder) => ({ folder, nestDepth: 0 }));
  }

  const result: HierarchicalFolderEntry<T>[] = [];
  const visited = new Set<number>();

  const emit = (index: number, depth: number) => {
    if (visited.has(index)) return;
    visited.add(index);
    result.push({ folder: folders[index]!, nestDepth: Math.min(depth, 2) });
    const kids = childrenByParent.get(index);
    if (kids) {
      for (const kid of kids) emit(kid, depth + 1);
    }
  };

  for (let i = 0; i < folders.length; i += 1) {
    if (!parentIndexByChild.has(i)) {
      emit(i, 0);
    }
  }
  for (let i = 0; i < folders.length; i += 1) {
    emit(i, 0);
  }
  return result;
}

export interface SubProjectBucket {
  readonly key: string;
  readonly label: string;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
}

const GROUP_MERGE_RULES: ReadonlyArray<{
  readonly prefix: string;
  readonly folderName: string;
  readonly aliases: ReadonlyArray<string>;
}> = [
  { prefix: "dowel-desk", folderName: "Dowel Desk", aliases: ["dowel", "skadis"] },
  { prefix: "bb-droid", folderName: "BB Droid", aliases: ["bb droid", "bb-8", "bb8"] },
  { prefix: "pinecone-", folderName: "Pinecone Cottage", aliases: ["pinecone", "wichtel"] },
  {
    prefix: "balloon-lamp",
    folderName: "Balloon Lamp",
    aliases: ["hot air balloon", "balloon lamp"],
  },
  {
    prefix: "photo-lamp",
    folderName: "Photo Lamp",
    aliases: ["lithographic", "lithophane", "photo lamp"],
  },
  { prefix: "slime-controller", folderName: "Slime Controller", aliases: ["slime"] },
  { prefix: "battery-dispenser", folderName: "Battery Dispenser", aliases: ["battery dispenser"] },
  { prefix: "filament-rack", folderName: "Filament Rack", aliases: ["filament rack"] },
  { prefix: "mug-riser", folderName: "Mug Riser", aliases: ["mug riser", "mug holder"] },
  {
    prefix: "timberwolves-ornament",
    folderName: "Timberwolves Ornament",
    aliases: ["timberwolf", "timberwolves"],
  },
  { prefix: "coyote-", folderName: "Coyote", aliases: ["coyote"] },
  { prefix: "christmas-gnome", folderName: "Christmas Gnome", aliases: ["gnome"] },
  {
    prefix: "hardware-organizer",
    folderName: "Hardware Organizer",
    aliases: ["screw/bolt/nut", "hardware organizer"],
  },
  { prefix: "kitty-keychain", folderName: "Kitty Keychain", aliases: ["keychain", "cat6"] },
  {
    prefix: "threaded-spool",
    folderName: "Threaded Spool",
    aliases: ["filament spool", "threaded spool"],
  },
];

const EXTRA_BUCKETS: ReadonlyArray<{
  readonly key: string;
  readonly folderName: string;
  readonly aliases: ReadonlyArray<string>;
}> = [
  { key: "rolling-tray", folderName: "Rolling Tray", aliases: ["rolling tray", "zia"] },
  { key: "spiral-pumpkin", folderName: "Spiral Pumpkin", aliases: ["spiral pumpkin", "pumpkin"] },
];

function slugToTitle(slug: string): string {
  return slug
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

interface SubProjectCandidate {
  readonly key: string;
  readonly folderName: string;
  readonly terms: ReadonlyArray<string>;
}

function buildCandidates(folderNames: ReadonlyArray<string>): ReadonlyArray<SubProjectCandidate> {
  const byKey = new Map<string, { folderName: string; terms: Set<string> }>();

  for (const folder of folderNames) {
    const low = folder.toLowerCase();
    const mergeRule = GROUP_MERGE_RULES.find((r) => low === r.prefix || low.startsWith(r.prefix));
    const key = mergeRule ? mergeRule.prefix.replace(/-$/, "") : low;
    const folderName = mergeRule ? mergeRule.folderName : slugToTitle(folder);
    let entry = byKey.get(key);
    if (!entry) {
      entry = { folderName, terms: new Set<string>() };
      byKey.set(key, entry);
    }
    entry.terms.add(low);
    entry.terms.add(low.replaceAll("-", " "));
    entry.terms.add(folderName.toLowerCase());
    if (mergeRule) {
      for (const alias of mergeRule.aliases) entry.terms.add(alias.toLowerCase());
    }
  }

  for (const extra of EXTRA_BUCKETS) {
    if (!byKey.has(extra.key)) {
      byKey.set(extra.key, {
        folderName: extra.folderName,
        terms: new Set([extra.key, extra.folderName.toLowerCase(), ...extra.aliases]),
      });
    }
  }

  return Array.from(byKey.entries()).map(([key, val]) => ({
    key,
    folderName: val.folderName,
    terms: Array.from(val.terms).sort((a, b) => b.length - a.length),
  }));
}

function matchSubProject(
  title: string,
  candidates: ReadonlyArray<SubProjectCandidate>,
): SubProjectCandidate | null {
  const lowTitle = title.toLowerCase();

  const sepIdx = title.indexOf(" · ");
  if (sepIdx > 0 && sepIdx < 40) {
    const prefix = title.slice(0, sepIdx).trim().toLowerCase();
    if (prefix !== "3d printer" && prefix !== "general") {
      for (const cand of candidates) {
        if (
          cand.folderName.toLowerCase() === prefix ||
          cand.terms.some((t) => prefix.includes(t))
        ) {
          return cand;
        }
      }
    }
  }

  let best: SubProjectCandidate | null = null;
  let bestScore = 0;
  for (const cand of candidates) {
    for (const term of cand.terms) {
      if (term.length < 4) continue;
      if (lowTitle.includes(term) && term.length > bestScore) {
        best = cand;
        bestScore = term.length;
      }
    }
  }
  return best;
}

export interface ThreadSubProjectTag {
  readonly key: string;
  readonly label: string;
  readonly badgeClass: string;
}

/**
 * Resolves a color-coded sub-project tag for a single thread (used in Flat view & tooltips).
 */
export function resolveThreadSubProjectTag(
  workspaceRoot: string | null | undefined,
  title: string,
  subProjectsByRoot: SubProjectsByRoot,
): ThreadSubProjectTag | null {
  if (!workspaceRoot) return null;
  const discovered = subProjectsByRoot[workspaceRoot];
  if (!discovered || discovered.length === 0) return null;
  const candidates = buildCandidates(discovered);
  const matched = matchSubProject(title, candidates);
  if (!matched) return null;
  const accent = resolveSubProjectVisualAccent(matched.key);
  return {
    key: matched.key,
    label: matched.folderName,
    badgeClass: accent.badgeBg,
  };
}

/**
 * Returns sub-project buckets for projects that have discovered `projects/*` subfolders
 * (e.g. `3D Printer`), or `null` for ordinary single-level projects.
 */
export function groupThreadsBySubProject(
  group: SidebarProjectSnapshot,
  threads: ReadonlyArray<EnvironmentThreadShell>,
  subProjectsByRoot: SubProjectsByRoot,
): ReadonlyArray<SubProjectBucket> | null {
  if (threads.length === 0) return null;

  const discoveredFolders: string[] = [];
  for (const member of group.memberProjects) {
    const found = subProjectsByRoot[member.workspaceRoot];
    if (found && found.length > 0) {
      for (const name of found) {
        if (!discoveredFolders.includes(name)) discoveredFolders.push(name);
      }
    }
  }
  if (discoveredFolders.length === 0) return null;

  const candidates = buildCandidates(discoveredFolders);
  const buckets = new Map<string, { folderName: string; threads: EnvironmentThreadShell[] }>();
  const general: EnvironmentThreadShell[] = [];

  for (const thread of threads) {
    const matched = matchSubProject(thread.title, candidates);
    if (!matched) {
      general.push(thread);
      continue;
    }
    let bucket = buckets.get(matched.key);
    if (!bucket) {
      bucket = { folderName: matched.folderName, threads: [] };
      buckets.set(matched.key, bucket);
    }
    bucket.threads.push(thread);
  }

  if (buckets.size === 0) return null;

  const result: SubProjectBucket[] = Array.from(buckets.entries()).map(([key, val]) => ({
    key,
    label: val.folderName,
    threads: val.threads,
  }));
  if (general.length > 0) {
    result.push({ key: "__general__", label: slugToTitle("general"), threads: general });
  }
  return result;
}

export function treeRailClassForThread(
  accent: VisualAccentStyle,
  level: "project" | "subproject",
  projectNestDepth = 0,
): string {
  if (level === "subproject") {
    return cn("ml-5 border-l-2 pl-2", projectNestDepth > 0 && "ml-7", accent.railBorder);
  }
  return cn(
    projectNestDepth === 0 ? "ml-2.5" : projectNestDepth === 1 ? "ml-5" : "ml-7",
    "border-l-2 pl-2",
    accent.railBorder,
  );
}

export const SidebarSubProjectHeader = memo(function SidebarSubProjectHeader(props: {
  readonly bucketKey: string;
  readonly label: string;
  readonly count: number;
  readonly collapsed: boolean;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly externalStatusMap: ExternalStatusMap;
  readonly parentAccent: VisualAccentStyle;
  readonly nestDepth?: number | undefined;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const subAccent = resolveSubProjectVisualAccent(props.bucketKey);
  const summary = summarizeFolderLiveStatus(props.threads, props.externalStatusMap);
  const dot = resolveExternalFolderDot(props.threads, props.externalStatusMap);
  const Icon = props.collapsed ? FolderIcon : FolderOpenIcon;

  return (
    <li
      className={cn(
        "list-none border-l-2 pl-2 py-0.5",
        props.nestDepth && props.nestDepth > 0 ? "ml-5" : "ml-2.5",
        props.parentAccent.railBorder,
      )}
    >
      <button
        type="button"
        aria-expanded={!props.collapsed}
        onClick={props.onToggle}
        className={cn(
          "flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-sidebar-foreground/90 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          subAccent.headerBg,
        )}
      >
        <Icon aria-hidden className={cn("size-3.5 shrink-0", subAccent.iconColor)} />
        <span className="min-w-0 flex-1 truncate font-medium">{props.label}</span>
        {summary.inputCount > 0 ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warning/15 px-1.5 py-0.5 font-medium text-2xs text-warning tabular-nums">
            <span aria-hidden className="size-1.5 rounded-full bg-warning" />
            {gt`${summary.inputCount} input`}
          </span>
        ) : summary.workingCount > 0 ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-info/15 px-1.5 py-0.5 font-medium text-2xs text-info tabular-nums">
            <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-info" />
            {gt`${summary.workingCount} live`}
          </span>
        ) : dot === "unread" ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/15 px-1.5 py-0.5 font-medium text-2xs text-success">
            <span aria-hidden className="size-1.5 rounded-full bg-success" />
            <span className="sr-only">{gt`Unread`}</span>
          </span>
        ) : null}
        <span
          className={cn(
            "shrink-0 rounded-full px-1.5 py-0.5 font-medium text-2xs tabular-nums",
            subAccent.badgeBg,
          )}
        >
          {props.count}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 opacity-70 transition-transform",
            props.collapsed && "-rotate-90",
          )}
        />
      </button>
    </li>
  );
});
