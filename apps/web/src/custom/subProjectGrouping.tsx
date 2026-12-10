import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { ChevronDownIcon, FolderIcon } from "lucide-react";
import { useGT } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import {
  resolveExternalFolderDot,
  type ExternalStatusMap,
  type SubProjectsByRoot,
} from "./externalSessionStatus";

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

const SUB_DOT_CLASS = {
  attention: "bg-warning",
  unread: "bg-success",
  working: "bg-info",
} as const;

export const SidebarSubProjectHeader = memo(function SidebarSubProjectHeader(props: {
  readonly label: string;
  readonly count: number;
  readonly collapsed: boolean;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly externalStatusMap: ExternalStatusMap;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const dot = resolveExternalFolderDot(props.threads, props.externalStatusMap);
  const dotLabel =
    dot === "attention" ? gt`Needs input` : dot === "working" ? gt`Working` : gt`Unread`;
  return (
    <li className="list-none pl-3">
      <button
        type="button"
        aria-expanded={!props.collapsed}
        onClick={props.onToggle}
        className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-(--control-radius) px-2 text-left text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <FolderIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
        <span className="min-w-0 flex-1 truncate font-medium">{props.label}</span>
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", SUB_DOT_CLASS[dot])}>
            <span className="sr-only">{dotLabel}</span>
          </span>
        ) : null}
        <span className="text-2xs tabular-nums opacity-70">{props.count}</span>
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
