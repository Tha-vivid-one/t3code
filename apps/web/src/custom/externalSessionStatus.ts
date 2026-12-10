import { useSyncExternalStore } from "react";

export type ExternalSessionLiveState = "working" | "input" | "waiting" | "idle";

export interface ExternalSessionStatusEntry {
  readonly state: ExternalSessionLiveState;
  readonly lastAssistantAt: string | null;
  readonly updatedAt: string;
  readonly provider: "antigravity" | "claudeAgent";
}

export type ExternalStatusMap = Readonly<Record<string, ExternalSessionStatusEntry>>;
export type SubProjectsByRoot = Readonly<Record<string, ReadonlyArray<string>>>;

const EMPTY_STATUS: ExternalStatusMap = Object.freeze({});
const EMPTY_SUBPROJECTS: SubProjectsByRoot = Object.freeze({});

let statusMap: ExternalStatusMap = EMPTY_STATUS;
let subProjectsByRoot: SubProjectsByRoot = EMPTY_SUBPROJECTS;
const statusListeners = new Set<() => void>();
const subProjectListeners = new Set<() => void>();
let pollingStarted = false;

function emitStatus() {
  for (const listener of statusListeners) listener();
}

function emitSubProjects() {
  for (const listener of subProjectListeners) listener();
}

async function fetchExternalStatus() {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  try {
    const res = await fetch("/api/custom/external-status", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { statuses?: Record<string, ExternalSessionStatusEntry> };
    if (data && typeof data.statuses === "object" && data.statuses !== null) {
      statusMap = data.statuses;
      emitStatus();
    }
  } catch {
    // Non-fatal: server might be restarting or running upstream without custom route
  }
}

async function fetchSubProjects() {
  try {
    const res = await fetch("/api/custom/subprojects", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { byWorkspaceRoot?: Record<string, string[]> };
    if (data && typeof data.byWorkspaceRoot === "object" && data.byWorkspaceRoot !== null) {
      subProjectsByRoot = data.byWorkspaceRoot;
      emitSubProjects();
    }
  } catch {
    // Non-fatal
  }
}

function ensurePolling() {
  if (pollingStarted || typeof window === "undefined") return;
  pollingStarted = true;
  void fetchExternalStatus();
  void fetchSubProjects();
  window.setInterval(() => void fetchExternalStatus(), 4_000);
  window.setInterval(() => void fetchSubProjects(), 60_000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      void fetchExternalStatus();
    }
  });
}

export function useExternalSessionStatusMap(): ExternalStatusMap {
  return useSyncExternalStore(
    (onStoreChange) => {
      ensurePolling();
      statusListeners.add(onStoreChange);
      return () => {
        statusListeners.delete(onStoreChange);
      };
    },
    () => statusMap,
    () => EMPTY_STATUS,
  );
}

export function useSubProjectsByRoot(): SubProjectsByRoot {
  return useSyncExternalStore(
    (onStoreChange) => {
      ensurePolling();
      subProjectListeners.add(onStoreChange);
      return () => {
        subProjectListeners.delete(onStoreChange);
      };
    },
    () => subProjectsByRoot,
    () => EMPTY_SUBPROJECTS,
  );
}

export type ExternalBadgeKind = "working" | "input" | "unread" | null;

/**
 * Resolves a live status badge for externally-synced Antigravity / Claude threads
 * that do not have native T3 Code runs attached.
 */
export function resolveExternalThreadBadge(
  threadId: string,
  lastVisitedAt: string | null | undefined,
  map: ExternalStatusMap,
): ExternalBadgeKind {
  const entry = map[threadId];
  if (!entry) return null;
  if (entry.state === "input") return "input";
  if (entry.state === "working") return "working";
  if (entry.state === "waiting" && entry.lastAssistantAt !== null) {
    const assistantMs = Date.parse(entry.lastAssistantAt);
    if (Number.isNaN(assistantMs)) return null;
    if (!lastVisitedAt) return "unread";
    const visitedMs = Date.parse(lastVisitedAt);
    if (Number.isNaN(visitedMs) || assistantMs > visitedMs) return "unread";
  }
  return null;
}

export function resolveExternalFolderDot(
  threads: ReadonlyArray<{
    readonly id: string;
    readonly lastVisitedAt?: string | null | undefined;
  }>,
  map: ExternalStatusMap,
): "attention" | "unread" | "working" | null {
  let hasUnread = false;
  let hasWorking = false;
  for (const thread of threads) {
    const badge = resolveExternalThreadBadge(thread.id, thread.lastVisitedAt, map);
    if (badge === "input") return "attention";
    if (badge === "unread") hasUnread = true;
    else if (badge === "working") hasWorking = true;
  }
  return hasUnread ? "unread" : hasWorking ? "working" : null;
}
