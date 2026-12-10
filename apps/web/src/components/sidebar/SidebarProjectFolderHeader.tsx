import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { ContextMenuSource } from "@t3tools/contracts";
import { ChevronDownIcon, PlusIcon } from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import {
  resolveExternalFolderDot,
  useExternalSessionStatusMap,
} from "../../custom/externalSessionStatus";
import {
  resolveProjectVisualAccent,
  summarizeFolderLiveStatus,
} from "../../custom/subProjectGrouping";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const FOLDER_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg({ context: "project folder status, read after its name" })`, needs you`,
  failed: msg({ context: "project folder status, read after its name" })`, failed`,
  unread: msg({ context: "project folder status, read after its name" })`, done`,
  working: msg({ context: "project folder status, read after its name" })`, working`,
} as const;

/** The folder's sidebar tree row; its thread rows name it as their parent. */
export function sidebarFolderRowId(projectKey: string) {
  return `folder:${projectKey}`;
}

/**
 * A project folder in the boring sidebar. It reads like a shelf header: a trailing
 * count and chevron, with the count only while closed and a status dot whenever hidden
 * threads need you.
 */
export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  group: SidebarProjectSnapshot;
  collapsed: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  allThreads?: readonly EnvironmentThreadShell[] | undefined;
  nestDepth?: number | undefined;
  onToggle: (group: SidebarProjectSnapshot) => void;
  onNewThread: (group: SidebarProjectSnapshot) => void;
  onContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { group, collapsed, hiddenThreads, allThreads, nestDepth = 0 } = props;
  const rowId = sidebarFolderRowId(group.projectKey);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const externalStatusMap = useExternalSessionStatusMap();
  const accent = resolveProjectVisualAccent(group);
  const statusThreads = allThreads ?? hiddenThreads;
  const totalCount = statusThreads.length;
  const hasHiddenThreads = hiddenThreads.length > 0;
  const threadsWithVisited =
    statusThreads.length > 0
      ? statusThreads.map((thread) => ({
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            localLastVisitedAtById[
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
            ],
          ),
        }))
      : [];
  const summary = summarizeFolderLiveStatus(threadsWithVisited, externalStatusMap);
  const nativeDot = hasHiddenThreads ? resolveSidebarFolderDot(threadsWithVisited) : null;
  const externalDot = hasHiddenThreads
    ? resolveExternalFolderDot(threadsWithVisited, externalStatusMap)
    : null;
  const dot =
    nativeDot === "attention" || externalDot === "attention"
      ? "attention"
      : (nativeDot ?? externalDot);
  const hasCount = totalCount > 0;
  return (
    <li
      data-testid="sidebar-project-folder"
      className={cn(
        "group/project-folder relative list-none",
        nestDepth === 0 && "mt-2.5 first:mt-0",
        nestDepth === 1 && "mt-1 ml-2.5 border-l-2 border-sidebar-border/70 pl-2",
        nestDepth >= 2 && "mt-1 ml-5 border-l-2 border-sidebar-border/70 pl-2",
      )}
    >
      <button
        type="button"
        data-sidebar-row={rowId}
        aria-expanded={!collapsed}
        onClick={() => props.onToggle(group)}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            group,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className={cn(
          "relative flex h-8 w-full cursor-pointer items-center gap-2 overflow-hidden rounded-md pr-2 pl-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          accent.headerBg,
        )}
      >
        <span
          aria-hidden
          className={cn("absolute inset-y-1 left-0.5 w-0.5 rounded-full", accent.accentBar)}
        />
        <ProjectFavicon
          project={group}
          fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
          className="size-4 shrink-0"
        />
        <span className="min-w-0 flex-1 truncate font-semibold text-xs text-sidebar-foreground">
          {group.displayName}
        </span>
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
        ) : dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        {/* Widens to the new-thread button while it shows; empty, it also gives back its flex gap. */}
        <span
          className={cn(
            "flex min-w-0 shrink-0 justify-end group-hover/project-folder:min-w-4 group-has-[[data-sidebar-action-for]:focus]/project-folder:min-w-4 pointer-coarse:min-w-4",
            !hasCount &&
              "-ml-2 group-hover/project-folder:ml-0 group-has-[[data-sidebar-action-for]:focus]/project-folder:ml-0 pointer-coarse:ml-0",
          )}
        >
          {hasCount ? (
            <span
              className={cn(
                "rounded-full px-1.5 py-0.5 font-medium text-2xs tabular-nums group-hover/project-folder:invisible group-has-[[data-sidebar-action-for]:focus]/project-folder:invisible pointer-coarse:invisible",
                accent.badgeBg,
              )}
            >
              {totalCount}
            </span>
          ) : null}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
      {/* Sits over the count, which hides on hover or focus, and left of the chevron. */}
      <span className="absolute inset-y-0 right-6 flex items-center opacity-0 focus-within:opacity-100 group-hover/project-folder:opacity-100 pointer-coarse:opacity-100">
        <SharedTooltipTrigger
          render={
            <Button
              data-sidebar-action-for={rowId}
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`New thread in ${{ project: group.displayName }}`}
              onClick={() => props.onNewThread(group)}
            />
          }
          label={
            <>
              <T>
                New thread in <Var>{group.displayName}</Var>
              </T>
            </>
          }
        >
          <PlusIcon aria-hidden />
        </SharedTooltipTrigger>
      </span>
    </li>
  );
});
