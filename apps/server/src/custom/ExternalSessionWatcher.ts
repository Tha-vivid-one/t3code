// @effect-diagnostics nodeBuiltinImport:off
// @effect-diagnostics globalDate:off
// @effect-diagnostics globalDateInEffect:off
// @effect-diagnostics tryCatchInEffectGen:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeCrypto from "node:crypto";

import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  EventId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import { HttpRouter, HttpServerResponse } from "effect/http";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ImportedHistory from "../orchestration-v2/importedHistory.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as ProjectService from "../project/ProjectService.ts";

export type ExternalSessionLiveState = "working" | "input" | "waiting" | "idle";

export interface ExternalSessionStatusEntry {
  readonly state: ExternalSessionLiveState;
  readonly lastAssistantAt: string | null;
  readonly updatedAt: string;
  readonly provider: "antigravity" | "claudeAgent";
}

export interface ExternalStatusSnapshot {
  readonly updatedAt: string;
  readonly statuses: Record<string, ExternalSessionStatusEntry>;
}

const IMPORT_PREFIX = "agent-session-import:v2";
const POLL_INTERVAL_MS = 5_000;
const ACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000;
const CLAUDE_WORKING_GRACE_MS = 15_000;
const MAX_CLAUDE_MESSAGES = 200;

const HOME_DIR = NodeOS.homedir();
const ANTIGRAVITY_DIR = NodePath.join(HOME_DIR, ".gemini", "antigravity");
const ANTIGRAVITY_SUMMARIES_DB = NodePath.join(ANTIGRAVITY_DIR, "conversation_summaries.db");
const ANTIGRAVITY_BRAIN_DIR = NodePath.join(ANTIGRAVITY_DIR, "brain");
const CLAUDE_PROJECTS_DIR = NodePath.join(HOME_DIR, ".claude", "projects");

const USER_REQUEST_RE = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/;
const THOUGHT_SUFFIX_RE = /^(.*)-(minimal|low|medium|high|max)$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLAUDE_NOISE_RE =
  /^(?:<local-command-stdout>|<local-command-stderr>|<local-command-caveat>|<bash-stdout>|<bash-stderr>|<task-notification>|<command-name>|<command-message>)/;
const WAKE_PREFIX_RE = /^\s*(?:<wake(?:\s[^>]*)?>|<project\s+id="chan_)/i;
const XML_NOTE_RE = /<note\b[^>]*>([\s\S]*?)<\/note>/i;
const XML_USER_CITED_RE = /<cited\b[^>]*author="user"[^>]*>([\s\S]*?)<\/cited>/i;
const XML_ANY_CITED_RE = /<cited\b[^>]*>([\s\S]*?)<\/cited>/i;
const XML_TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s[^>]*)?>/g;
const RELAY_BOILERPLATE_RE =
  /^(?:The (?:note|messages?|message) below (?:was|were|are) (?:written|picked|added) by |User messages are copied verbatim)/i;

function isRawXmlTitle(title: string): boolean {
  const trimmed = title.trim();
  return trimmed.startsWith("<") && (trimmed.includes(">") || trimmed.length > 2);
}

function extractCleanTitle(raw: string): string {
  if (!raw) return "Untitled thread";
  let source = raw;
  const noteMatch = XML_NOTE_RE.exec(source);
  if (noteMatch?.[1]?.trim()) {
    source = noteMatch[1];
  } else {
    const userCited = XML_USER_CITED_RE.exec(source);
    if (userCited?.[1]?.trim()) {
      source = userCited[1];
    } else {
      const anyCited = XML_ANY_CITED_RE.exec(source);
      if (anyCited?.[1]?.trim()) {
        source = anyCited[1];
      }
    }
  }
  const withoutTags = source.replace(WAKE_PREFIX_RE, "").replace(XML_TAG_RE, "\n");
  for (const rawLine of withoutTags.split("\n")) {
    const line = rawLine.replace(/\s+/g, " ").trim();
    if (!line || RELAY_BOILERPLATE_RE.test(line)) continue;
    if (line.length <= 80) return line;
    const clipped = line.slice(0, 80);
    const lastSpace = clipped.lastIndexOf(" ");
    return (lastSpace > 48 ? clipped.slice(0, lastSpace) : clipped).trim();
  }
  return "Untitled thread";
}

// Shared in-memory live status registry served by GET /api/custom/external-status
let latestStatusSnapshot: ExternalStatusSnapshot = {
  updatedAt: new Date().toISOString(),
  statuses: {},
};

function normalizeIso(raw: string | null | undefined, fallback: string): string {
  if (!raw || typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const normalized = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
  const parsed = Date.parse(
    normalized.endsWith("Z") || /[+-]\d\d:\d\d$/.test(normalized) ? normalized : `${normalized}Z`,
  );
  if (Number.isNaN(parsed)) return fallback;
  return new Date(parsed).toISOString();
}

const SUBPROJECTS_CACHE_PATH = NodePath.join(
  HOME_DIR,
  ".t3",
  "userdata",
  "custom-subprojects.json",
);

function canonicalPath(p: string): string {
  const norm = NodePath.resolve(p);
  // Normalize the known macOS symlink alias without touching ~/Documents on disk
  return norm.replace("/Documents/01 Projects/Valt/", "/Documents/Projects/Hashcash/Valt/");
}

function parseWorkspaceUris(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string" || !item.trim()) continue;
      let fp = item;
      if (item.startsWith("file://")) {
        try {
          fp = decodeURIComponent(new URL(item).pathname);
        } catch {
          continue;
        }
      }
      const norm = NodePath.resolve(fp);
      if (!out.includes(norm)) out.push(norm);
    }
    return out;
  } catch {
    return [];
  }
}

function cleanUserContent(raw: string): string {
  const match = USER_REQUEST_RE.exec(raw);
  if (match?.[1]?.trim()) return match[1].trim();
  return raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, "")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, "")
    .trim();
}

function readFullTranscriptLine(
  fullPath: string,
  lineIndex: number,
): Record<string, unknown> | null {
  try {
    if (!NodeFS.existsSync(fullPath)) return null;
    const raw = NodeFS.readFileSync(fullPath, "utf8");
    const lines = raw.split("\n");
    const target = lines[lineIndex];
    if (!target) return null;
    const parsed: unknown = JSON.parse(target);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

interface ParsedAgTranscript {
  readonly messages: ReadonlyArray<ImportedHistory.ImportedHistoryMessage>;
  readonly lastModel: string | null;
  readonly lastAssistantAt: string | null;
  readonly lastRole: "user" | "assistant" | null;
}

function parseAgTranscript(conversationId: string, fallbackIso: string): ParsedAgTranscript {
  const logsDir = NodePath.join(ANTIGRAVITY_BRAIN_DIR, conversationId, ".system_generated", "logs");
  const compactPath = NodePath.join(logsDir, "transcript.jsonl");
  const fullPath = NodePath.join(logsDir, "transcript_full.jsonl");
  if (!NodeFS.existsSync(compactPath)) {
    return { messages: [], lastModel: null, lastAssistantAt: null, lastRole: null };
  }

  const messages: Array<ImportedHistory.ImportedHistoryMessage> = [];
  let lastModel: string | null = null;
  let lastAssistantAt: string | null = null;
  let lastRole: "user" | "assistant" | null = null;

  let rawText: string;
  try {
    rawText = NodeFS.readFileSync(compactPath, "utf8");
  } catch {
    return { messages: [], lastModel: null, lastAssistantAt: null, lastRole: null };
  }

  const lines = rawText.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim();
    if (!line) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const stepType = entry.type;
    if (stepType !== "USER_INPUT" && stepType !== "PLANNER_RESPONSE") continue;

    if (stepType === "PLANNER_RESPONSE" && typeof entry.model === "string" && entry.model.trim()) {
      lastModel = entry.model.trim();
    }

    const truncated = entry.truncated_fields;
    if (Array.isArray(truncated) && truncated.includes("content")) {
      const fullEntry = readFullTranscriptLine(fullPath, i);
      if (fullEntry && typeof fullEntry.content === "string") {
        entry = fullEntry;
      }
    }

    const content = entry.content;
    if (typeof content !== "string" || !content.trim()) continue;
    const createdAt = normalizeIso(
      typeof entry.created_at === "string" ? entry.created_at : null,
      fallbackIso,
    );

    if (stepType === "USER_INPUT") {
      const text = cleanUserContent(content);
      if (!text) continue;
      messages.push({ role: "user", text, createdAt });
      lastRole = "user";
    } else if (stepType === "PLANNER_RESPONSE") {
      const text = content.trim();
      if (!text) continue;
      messages.push({ role: "assistant", text, createdAt });
      lastAssistantAt = createdAt;
      lastRole = "assistant";
    }
  }

  return { messages, lastModel, lastAssistantAt, lastRole };
}

function buildAgModelSelection(
  rawModel: string | null,
): OrchestrationV2AppThread["modelSelection"] {
  const instanceId = ProviderInstanceId.make("antigravity");
  if (!rawModel) {
    return {
      instanceId,
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "high" }],
    };
  }
  const m = rawModel.trim();
  const match = THOUGHT_SUFFIX_RE.exec(m);
  if (match?.[1] && match[2]) {
    return {
      instanceId,
      model: match[1],
      options: [{ id: "thought_level", value: match[2] }],
    };
  }
  return { instanceId, model: m };
}

function extractClaudeText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (
        typeof block === "object" &&
        block !== null &&
        "type" in block &&
        (block.type === "text" || block.type === "input_text" || block.type === "output_text") &&
        "text" in block &&
        typeof block.text === "string" &&
        block.text.trim()
      ) {
        parts.push(block.text.trim());
      }
    }
    return parts.join("\n").trim();
  }
  return "";
}

function isExcludedClaudeCwd(cwd: string | null): boolean {
  if (!cwd) return true;
  const norm = canonicalPath(cwd);
  if (norm === canonicalPath(HOME_DIR)) return true;
  if (norm.startsWith("/tmp") || norm.startsWith("/private/tmp")) return true;
  if (norm.includes("/Library/Application Support/Claude/scratch-workspaces/")) return true;
  return false;
}

function splitClaudeWorktree(cwd: string): { projectRoot: string; worktreePath: string | null } {
  const norm = NodePath.resolve(cwd);
  const marker = "/.claude/worktrees/";
  const idx = norm.indexOf(marker);
  if (idx !== -1) {
    const parent = norm.slice(0, idx);
    if (parent) {
      return { projectRoot: parent, worktreePath: norm };
    }
  }
  return { projectRoot: norm, worktreePath: null };
}

interface ParsedClaudeTranscript {
  readonly cwd: string | null;
  readonly title: string;
  readonly model: string;
  readonly branch: string | null;
  readonly messages: ReadonlyArray<ImportedHistory.ImportedHistoryMessage>;
  readonly omitted: number;
  readonly hasExplicitTitle: boolean;
  readonly lastAssistantAt: string | null;
  readonly liveState: ExternalSessionLiveState;
}

function parseClaudeTranscript(
  jsonlPath: string,
  mtimeMs: number,
  fallbackIso: string,
): ParsedClaudeTranscript {
  let cwd: string | null = null;
  let aiTitle: string | null = null;
  let customTitle: string | null = null;
  let model = "claude-opus-5-5";
  let branch: string | null = null;
  const messages: Array<ImportedHistory.ImportedHistoryMessage> = [];
  let lastAssistantAt: string | null = null;
  let lastRecordKind: "user" | "assistant_text" | "assistant_tool" | "assistant_ask_user" | null =
    null;

  let rawText: string;
  try {
    rawText = NodeFS.readFileSync(jsonlPath, "utf8");
  } catch {
    return {
      cwd: null,
      title: "Untitled thread",
      model,
      branch: null,
      messages: [],
      omitted: 0,
      hasExplicitTitle: false,
      lastAssistantAt: null,
      liveState: "idle",
    };
  }

  for (const rawLine of rawText.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (!cwd && typeof obj.cwd === "string" && obj.cwd.trim()) cwd = obj.cwd.trim();
    if (!branch && typeof obj.gitBranch === "string" && obj.gitBranch.trim())
      branch = obj.gitBranch.trim();
    if (typeof obj.customTitle === "string" && obj.customTitle.trim())
      customTitle = obj.customTitle.trim();
    if (typeof obj.aiTitle === "string" && obj.aiTitle.trim()) aiTitle = obj.aiTitle.trim();

    if (obj.isSidechain === true || obj.isMeta === true || obj.isCompactSummary === true) continue;

    const recType = obj.type;
    if (recType !== "user" && recType !== "assistant") continue;

    const msgObj = obj.message;
    if (typeof msgObj !== "object" || msgObj === null) continue;
    const msgRec = msgObj as Record<string, unknown>;

    if (
      typeof msgRec.model === "string" &&
      msgRec.model.trim() &&
      msgRec.model.trim() !== "<synthetic>"
    ) {
      model = msgRec.model.trim();
    }

    const content = msgRec.content;
    if (recType === "assistant" && Array.isArray(content)) {
      let hasAskUser = false;
      let hasToolUse = false;
      for (const block of content) {
        if (
          typeof block === "object" &&
          block !== null &&
          "type" in block &&
          block.type === "tool_use"
        ) {
          hasToolUse = true;
          if ("name" in block && block.name === "AskUserQuestion") {
            hasAskUser = true;
          }
        }
      }
      if (hasAskUser) lastRecordKind = "assistant_ask_user";
      else if (hasToolUse) lastRecordKind = "assistant_tool";
    }

    const text = extractClaudeText(content);
    if (!text) continue;
    if (
      recType === "user" &&
      (CLAUDE_NOISE_RE.test(text) ||
        text === "[Request interrupted by user]" ||
        text === "[Request interrupted by user for tool use]")
    ) {
      continue;
    }

    const createdAt = normalizeIso(
      typeof obj.timestamp === "string" ? obj.timestamp : null,
      fallbackIso,
    );
    messages.push({ role: recType, text, createdAt });
    if (recType === "user") {
      lastRecordKind = "user";
    } else {
      lastAssistantAt = createdAt;
      if (lastRecordKind !== "assistant_ask_user" && lastRecordKind !== "assistant_tool") {
        lastRecordKind = "assistant_text";
      }
    }
  }

  let omitted = 0;
  let trimmedMessages = messages;
  if (messages.length > MAX_CLAUDE_MESSAGES) {
    omitted = messages.length - MAX_CLAUDE_MESSAGES;
    trimmedMessages = [messages[0]!, ...messages.slice(-(MAX_CLAUDE_MESSAGES - 1))];
  }

  let title = customTitle ?? aiTitle ?? "";
  if (!title || isRawXmlTitle(title)) {
    const firstUser = trimmedMessages.find((m) => m.role === "user")?.text ?? "";
    title = extractCleanTitle(firstUser);
  }

  const recentlyTouched = Date.now() - mtimeMs <= CLAUDE_WORKING_GRACE_MS;
  let liveState: ExternalSessionLiveState = "idle";
  if (lastRecordKind === "assistant_ask_user") {
    liveState = "input";
  } else if (
    recentlyTouched &&
    (lastRecordKind === "user" || lastRecordKind === "assistant_tool")
  ) {
    liveState = "working";
  } else if (lastRecordKind === "assistant_text" && lastAssistantAt !== null) {
    liveState = "waiting";
  }

  return {
    cwd,
    title,
    model,
    branch,
    messages: trimmedMessages,
    omitted,
    hasExplicitTitle: Boolean(customTitle || aiTitle),
    lastAssistantAt,
    liveState,
  };
}

function readCachedSubProjects(): Record<string, string[]> {
  try {
    if (!NodeFS.existsSync(SUBPROJECTS_CACHE_PATH)) return {};
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(SUBPROJECTS_CACHE_PATH, "utf8"));
    if (typeof parsed === "object" && parsed !== null && "byWorkspaceRoot" in parsed) {
      const inner = (parsed as { byWorkspaceRoot?: unknown }).byWorkspaceRoot;
      if (typeof inner === "object" && inner !== null) {
        return inner as Record<string, string[]>;
      }
    }
  } catch {
    // Ignore malformed cache
  }
  return {};
}

export class ExternalSessionWatcher extends Context.Service<
  ExternalSessionWatcher,
  {
    readonly start: () => Effect.Effect<void>;
    readonly sweepOnce: () => Effect.Effect<void>;
  }
>()("t3/custom/ExternalSessionWatcher") {}

const make = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectService.ProjectService;
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;

  // Track last-synced fingerprints so unchanged external transcripts are skipped instantly
  const agFingerprints = new Map<string, string>();
  const claudeFingerprints = new Map<string, string>();

  const ensureProjectByRoot = Effect.fn("ExternalSessionWatcher.ensureProject")(function* (
    candidates: ReadonlyArray<string>,
    fallbackRoot: string,
    fallbackTitle: string,
    projectByCanon: Map<string, ProjectId>,
  ) {
    for (const candidate of candidates) {
      const existingId = projectByCanon.get(canonicalPath(candidate));
      if (existingId !== undefined) return existingId;
    }
    const targetRoot = candidates[0] ?? fallbackRoot;
    const canon = canonicalPath(targetRoot);
    const existingId = projectByCanon.get(canon);
    if (existingId !== undefined) return existingId;

    const title = NodePath.basename(targetRoot) || fallbackTitle;
    const projectId = ProjectId.make(NodeCrypto.randomUUID());
    const created = yield* projects
      .bootstrap({
        commandId: CommandId.make(`external-sync:project:${projectId}`),
        projectId,
        title,
        workspaceRoot: targetRoot,
      })
      .pipe(Effect.option);
    if (Option.isSome(created)) {
      projectByCanon.set(canon, created.value.project.id);
      return created.value.project.id;
    }
    return null;
  });

  const syncAntigravity = Effect.fn("ExternalSessionWatcher.syncAntigravity")(function* (
    projectByCanon: Map<string, ProjectId>,
    statuses: Record<string, ExternalSessionStatusEntry>,
  ) {
    if (!NodeFS.existsSync(ANTIGRAVITY_SUMMARIES_DB)) return;

    type AgSummaryRow = {
      conversation_id: string;
      title: string;
      last_modified_time: string;
      workspace_uris: string;
      status: string;
      not_fully_idle: number;
      step_count: number;
    };

    let rows: AgSummaryRow[] = [];
    try {
      const db = new NodeSqlite.DatabaseSync(ANTIGRAVITY_SUMMARIES_DB, { readOnly: true });
      try {
        rows = db
          .prepare(
            `SELECT conversation_id, title, last_modified_time, workspace_uris, status, not_fully_idle, step_count
             FROM conversation_summaries
             WHERE parent_conversation_id = ''
             ORDER BY last_modified_time DESC
             LIMIT 60`,
          )
          .all() as AgSummaryRow[];
      } finally {
        db.close();
      }
    } catch {
      return;
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cutoffMs = nowMs - ACTIVE_WINDOW_MS;

    for (const row of rows) {
      const cid = row.conversation_id;
      const updatedIso = normalizeIso(row.last_modified_time, nowIso);
      const updatedMs = Date.parse(updatedIso);
      const isRunning = row.status === "CASCADE_RUN_STATUS_RUNNING" || Boolean(row.not_fully_idle);
      const isRecent = isRunning || updatedMs >= cutoffMs;
      if (!isRecent) continue;

      const threadId = ThreadId.make(`import:antigravity:${cid}`);
      const compactPath = NodePath.join(
        ANTIGRAVITY_BRAIN_DIR,
        cid,
        ".system_generated",
        "logs",
        "transcript.jsonl",
      );
      let fileStamp = "";
      try {
        const st = NodeFS.statSync(compactPath);
        fileStamp = `${st.mtimeMs}:${st.size}`;
      } catch {
        continue;
      }

      const fp = `${row.step_count}:${row.status}:${row.not_fully_idle}:${fileStamp}`;
      const unchanged = agFingerprints.get(cid) === fp;

      // Always keep status map fresh; only re-parse & sync when transcript/status changed
      if (unchanged) {
        const prev = latestStatusSnapshot.statuses[threadId];
        if (prev) {
          statuses[threadId] = prev;
          continue;
        }
      }

      const parsed = parseAgTranscript(cid, updatedIso);
      if (parsed.messages.length === 0) continue;

      const lastMsgIso = parsed.messages[parsed.messages.length - 1]!.createdAt;
      const effectiveUpdated = lastMsgIso > updatedIso ? lastMsgIso : updatedIso;
      const state: ExternalSessionLiveState = isRunning
        ? "working"
        : parsed.lastRole === "assistant" && parsed.lastAssistantAt !== null
          ? "waiting"
          : "idle";

      statuses[threadId] = {
        state,
        lastAssistantAt: parsed.lastAssistantAt,
        updatedAt: effectiveUpdated,
        provider: "antigravity",
      };

      const existing = yield* Effect.option(
        orchestrator.getThreadRecords(threadId, ["messages", "runs"]),
      );

      if (Option.isSome(existing)) {
        const { thread, messages: stored, runs } = existing.value;
        if (thread.deletedAt === null && runs.length === 0) {
          const newEvents: Array<OrchestrationV2DomainEvent> = [];
          if (parsed.messages.length > stored.length) {
            for (let idx = stored.length; idx < parsed.messages.length; idx += 1) {
              newEvents.push(
                ...ImportedHistory.importedMessageEvents({
                  prefix: IMPORT_PREFIX,
                  threadId,
                  index: idx,
                  message: parsed.messages[idx]!,
                }),
              );
            }
          }
          const repairedTitle = isRawXmlTitle(thread.title)
            ? row.title.trim() && !isRawXmlTitle(row.title)
              ? row.title.trim()
              : extractCleanTitle(parsed.messages.find((m) => m.role === "user")?.text ?? "")
            : null;
          const nextTitle =
            repairedTitle && repairedTitle !== "Untitled thread" ? repairedTitle : thread.title;
          const titleChanged = nextTitle !== thread.title;
          const needsUnsettle =
            (newEvents.length > 0 || isRunning) && thread.settledOverride === "settled";
          if (needsUnsettle) {
            const nowUtc = DateTime.makeUnsafe(nowIso);
            const updatedUtc = DateTime.makeUnsafe(effectiveUpdated);
            newEvents.push({
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "thread.unsettled",
              threadId,
              providerInstanceId: ProviderInstanceId.make("antigravity"),
              occurredAt: nowUtc,
              payload: {
                ...thread,
                title: nextTitle,
                updatedAt: updatedUtc,
                settledOverride: "active",
                settledAt: null,
                unsettledAt: nowUtc,
              },
            });
          } else if (newEvents.length > 0 || titleChanged) {
            const updatedUtc = DateTime.makeUnsafe(effectiveUpdated);
            newEvents.push({
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "thread.metadata-updated",
              threadId,
              providerInstanceId: ProviderInstanceId.make("antigravity"),
              occurredAt: updatedUtc,
              payload: {
                ...thread,
                title: nextTitle,
                updatedAt: updatedUtc,
              },
            });
          }

          if (newEvents.length > 0) {
            yield* threadCommands
              .withLock(
                threadId,
                Effect.gen(function* () {
                  const allocated = yield* Effect.forEach(newEvents, (ev) =>
                    Effect.map(idAllocator.allocate.event({ threadId }), (id) => ({ ...ev, id })),
                  );
                  yield* eventSink.write({ events: allocated });
                }),
              )
              .pipe(Effect.ignoreCause);
          }
        }
        agFingerprints.set(cid, fp);
        continue;
      }

      // Brand-new Antigravity conversation: create live via EventSink!
      const wsPaths = parseWorkspaceUris(row.workspace_uris);
      const projectId = yield* ensureProjectByRoot(
        wsPaths,
        ANTIGRAVITY_DIR,
        "Antigravity",
        projectByCanon,
      );
      if (projectId === null) continue;

      const createdAt = DateTime.makeUnsafe(parsed.messages[0]!.createdAt);
      const updatedAt = DateTime.makeUnsafe(effectiveUpdated);
      const nowUtc = DateTime.makeUnsafe(nowIso);
      const rawAgTitle = row.title.trim();
      const title =
        rawAgTitle && !isRawXmlTitle(rawAgTitle)
          ? rawAgTitle
          : extractCleanTitle(parsed.messages.find((m) => m.role === "user")?.text ?? "");

      const appThread: OrchestrationV2AppThread = {
        createdBy: "system",
        creationSource: "server",
        id: threadId,
        projectId,
        title,
        providerInstanceId: ProviderInstanceId.make("antigravity"),
        modelSelection: buildAgModelSelection(parsed.lastModel),
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        branch: null,
        worktreePath: null,
        linkedPullRequest: null,
        branchPullRequest: null,
        activeProviderThreadId: null,
        historyOrigin: "v1_import",
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: threadId,
        },
        forkedFrom: null,
        createdAt,
        updatedAt,
        archivedAt: null,
        settledOverride: "active",
        settledAt: null,
        unsettledAt: nowUtc,
        snoozedUntil: null,
        snoozedAt: null,
        pinnedAt: null,
        pinOrderKey: null,
        activeOrderKey: null,
        lastVisitedAt: null,
        deletedAt: null,
      };

      const createEvents: Array<OrchestrationV2DomainEvent> = [
        {
          id: EventId.make(`${IMPORT_PREFIX}:thread:${threadId}:created`),
          type: "thread.created",
          threadId,
          providerInstanceId: ProviderInstanceId.make("antigravity"),
          occurredAt: createdAt,
          payload: appThread,
        },
        ...parsed.messages.flatMap((message, index) =>
          ImportedHistory.importedMessageEvents({
            prefix: IMPORT_PREFIX,
            threadId,
            index,
            message,
          }),
        ),
      ];

      yield* eventSink.write({ events: createEvents }).pipe(Effect.ignoreCause);
      agFingerprints.set(cid, fp);
    }
  });

  const syncClaude = Effect.fn("ExternalSessionWatcher.syncClaude")(function* (
    projectByCanon: Map<string, ProjectId>,
    statuses: Record<string, ExternalSessionStatusEntry>,
  ) {
    if (!NodeFS.existsSync(CLAUDE_PROJECTS_DIR)) return;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cutoffMs = nowMs - ACTIVE_WINDOW_MS;

    const bySessionId = new Map<string, { path: string; stat: NodeFS.Stats }>();
    let projectDirs: NodeFS.Dirent[] = [];
    try {
      projectDirs = NodeFS.readdirSync(CLAUDE_PROJECTS_DIR, { withFileTypes: true });
    } catch {
      return;
    }

    for (const dir of projectDirs) {
      if (!dir.isDirectory() && !dir.isSymbolicLink()) continue;
      const dirPath = NodePath.join(CLAUDE_PROJECTS_DIR, dir.name);
      let entries: string[] = [];
      try {
        entries = NodeFS.readdirSync(dirPath);
      } catch {
        continue;
      }
      for (const fileName of entries) {
        if (!fileName.endsWith(".jsonl")) continue;
        const sid = fileName.slice(0, -6);
        if (!UUID_RE.test(sid)) continue;
        const fullPath = NodePath.join(dirPath, fileName);
        let st: NodeFS.Stats;
        try {
          st = NodeFS.statSync(fullPath);
        } catch {
          continue;
        }
        if (!st.isFile() || st.mtimeMs < cutoffMs) continue;
        const prev = bySessionId.get(sid);
        if (
          !prev ||
          st.mtimeMs > prev.stat.mtimeMs ||
          (st.mtimeMs === prev.stat.mtimeMs && st.size > prev.stat.size)
        ) {
          bySessionId.set(sid, { path: canonicalPath(fullPath), stat: st });
        }
      }
    }

    for (const [sid, { path: jsonlPath, stat }] of bySessionId) {
      const threadId = ThreadId.make(`import:claudeAgent:${sid}`);
      const fp = `${stat.mtimeMs}:${stat.size}`;
      const unchanged = claudeFingerprints.get(sid) === fp;

      if (unchanged) {
        const prev = latestStatusSnapshot.statuses[threadId];
        if (prev) {
          // If it was "working" and mtime aged past grace period, re-evaluate once
          if (prev.state !== "working" || nowMs - stat.mtimeMs <= CLAUDE_WORKING_GRACE_MS) {
            statuses[threadId] = prev;
            continue;
          }
        }
      }

      const mtimeIso = new Date(stat.mtimeMs).toISOString();
      const parsed = parseClaudeTranscript(jsonlPath, stat.mtimeMs, mtimeIso);
      if (isExcludedClaudeCwd(parsed.cwd) || parsed.messages.length === 0) {
        claudeFingerprints.set(sid, fp);
        continue;
      }
      if (!parsed.hasExplicitTitle && WAKE_PREFIX_RE.test(parsed.messages[0]!.text)) {
        claudeFingerprints.set(sid, fp);
        continue;
      }

      const lastMsgIso = parsed.messages[parsed.messages.length - 1]!.createdAt;
      const effectiveUpdated = lastMsgIso > mtimeIso ? lastMsgIso : mtimeIso;

      statuses[threadId] = {
        state: parsed.liveState,
        lastAssistantAt: parsed.lastAssistantAt,
        updatedAt: effectiveUpdated,
        provider: "claudeAgent",
      };

      const existing = yield* Effect.option(
        orchestrator.getThreadRecords(threadId, ["messages", "runs"]),
      );

      if (Option.isSome(existing)) {
        const { thread, messages: stored, runs } = existing.value;
        if (thread.deletedAt === null && runs.length === 0) {
          const newEvents: Array<OrchestrationV2DomainEvent> = [];
          if (parsed.omitted === 0 && parsed.messages.length > stored.length) {
            for (let idx = stored.length; idx < parsed.messages.length; idx += 1) {
              newEvents.push(
                ...ImportedHistory.importedMessageEvents({
                  prefix: IMPORT_PREFIX,
                  threadId,
                  index: idx,
                  message: parsed.messages[idx]!,
                }),
              );
            }
          }
          const nextTitle =
            isRawXmlTitle(thread.title) && parsed.title !== "Untitled thread"
              ? parsed.title
              : thread.title;
          const titleChanged = nextTitle !== thread.title;
          const needsUnsettle =
            (newEvents.length > 0 ||
              parsed.liveState === "working" ||
              parsed.liveState === "input") &&
            thread.settledOverride === "settled";
          if (needsUnsettle) {
            const nowUtc = DateTime.makeUnsafe(nowIso);
            const updatedUtc = DateTime.makeUnsafe(effectiveUpdated);
            newEvents.push({
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "thread.unsettled",
              threadId,
              providerInstanceId: ProviderInstanceId.make("claudeAgent"),
              occurredAt: nowUtc,
              payload: {
                ...thread,
                title: nextTitle,
                updatedAt: updatedUtc,
                settledOverride: "active",
                settledAt: null,
                unsettledAt: nowUtc,
              },
            });
          } else if (newEvents.length > 0 || titleChanged) {
            const updatedUtc = DateTime.makeUnsafe(effectiveUpdated);
            newEvents.push({
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "thread.metadata-updated",
              threadId,
              providerInstanceId: ProviderInstanceId.make("claudeAgent"),
              occurredAt: updatedUtc,
              payload: {
                ...thread,
                title: nextTitle,
                updatedAt: updatedUtc,
              },
            });
          }

          if (newEvents.length > 0) {
            yield* threadCommands
              .withLock(
                threadId,
                Effect.gen(function* () {
                  const allocated = yield* Effect.forEach(newEvents, (ev) =>
                    Effect.map(idAllocator.allocate.event({ threadId }), (id) => ({ ...ev, id })),
                  );
                  yield* eventSink.write({ events: allocated });
                }),
              )
              .pipe(Effect.ignoreCause);
          }
        }
        claudeFingerprints.set(sid, fp);
        continue;
      }

      // Brand-new Claude Code session: create via EventSink with native resume cursor
      const { projectRoot, worktreePath } = splitClaudeWorktree(parsed.cwd!);
      const projectId = yield* ensureProjectByRoot(
        [projectRoot],
        projectRoot,
        NodePath.basename(projectRoot) || "Claude",
        projectByCanon,
      );
      if (projectId === null) continue;

      const driver = ProviderDriverKind.make("claudeAgent");
      const instanceId = ProviderInstanceId.make("claudeAgent");
      const providerThreadId = idAllocator.derive.providerThread({
        driver,
        providerInstanceId: instanceId,
        nativeThreadId: sid,
      });
      const createdAt = DateTime.makeUnsafe(parsed.messages[0]!.createdAt);
      const updatedAt = DateTime.makeUnsafe(effectiveUpdated);
      const nowUtc = DateTime.makeUnsafe(nowIso);

      const appThread: OrchestrationV2AppThread = {
        createdBy: "system",
        creationSource: "server",
        id: threadId,
        projectId,
        title: parsed.title,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: parsed.model },
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        branch: parsed.branch,
        worktreePath,
        linkedPullRequest: null,
        branchPullRequest: null,
        activeProviderThreadId: providerThreadId,
        historyOrigin: "v1_import",
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: threadId,
        },
        forkedFrom: null,
        createdAt,
        updatedAt,
        archivedAt: null,
        settledOverride: "active",
        settledAt: null,
        unsettledAt: nowUtc,
        snoozedUntil: null,
        snoozedAt: null,
        pinnedAt: null,
        pinOrderKey: null,
        activeOrderKey: null,
        lastVisitedAt: null,
        deletedAt: null,
      };

      const providerThread: OrchestrationV2ProviderThread = {
        id: providerThreadId,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: { driver, nativeId: sid, strength: "strong" },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        createdAt,
        updatedAt,
      };

      const createEvents: Array<OrchestrationV2DomainEvent> = [
        {
          id: EventId.make(`${IMPORT_PREFIX}:thread:${threadId}:created`),
          type: "thread.created",
          threadId,
          providerInstanceId: instanceId,
          occurredAt: createdAt,
          payload: appThread,
        },
        ...parsed.messages.flatMap((message, index) =>
          ImportedHistory.importedMessageEvents({
            prefix: IMPORT_PREFIX,
            threadId,
            index,
            message,
          }),
        ),
        {
          id: EventId.make(`${IMPORT_PREFIX}:provider-thread:${providerThreadId}`),
          type: "provider-thread.updated",
          threadId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: updatedAt,
          payload: providerThread,
        },
      ];

      yield* eventSink
        .write({ unlessNativeThreadOwned: providerThread, events: createEvents })
        .pipe(Effect.ignoreCause);

      yield* runtimes
        .upsert(
          {
            threadId,
            providerName: driver,
            providerInstanceId: instanceId,
            adapterKey: driver,
            runtimeMode: DEFAULT_RUNTIME_MODE,
            status: "stopped",
            lastSeenAt: effectiveUpdated,
            resumeCursor: { threadId, resume: sid },
            runtimePayload: { cwd: worktreePath ?? projectRoot },
          },
          { onConflict: "ignore" },
        )
        .pipe(Effect.ignoreCause);

      claudeFingerprints.set(sid, fp);
    }
  });

  const sweepOnce = Effect.fn("ExternalSessionWatcher.sweepOnce")(function* () {
    const snap = yield* projects.snapshot.pipe(Effect.option);
    const projectByCanon = new Map<string, ProjectId>();
    if (Option.isSome(snap)) {
      for (const proj of snap.value.projects) {
        if (proj.deletedAt !== null) continue;
        projectByCanon.set(canonicalPath(proj.workspaceRoot), proj.id);
      }
    }

    const statuses: Record<string, ExternalSessionStatusEntry> = {};
    yield* syncAntigravity(projectByCanon, statuses).pipe(Effect.ignoreCause);
    yield* syncClaude(projectByCanon, statuses).pipe(Effect.ignoreCause);

    latestStatusSnapshot = {
      updatedAt: new Date().toISOString(),
      statuses,
    };
  });

  const start = Effect.fn("ExternalSessionWatcher.start")(function* () {
    yield* Effect.sleep(Duration.seconds(2)).pipe(
      Effect.andThen(
        sweepOnce().pipe(
          Effect.tap(() =>
            Effect.logDebug("ExternalSessionWatcher sweep completed", {
              trackedCount: Object.keys(latestStatusSnapshot.statuses).length,
            }),
          ),
          Effect.repeat(Schedule.spaced(Duration.millis(POLL_INTERVAL_MS))),
          Effect.catchCause((cause) =>
            Effect.logWarning("ExternalSessionWatcher loop failed", { cause }),
          ),
        ),
      ),
      Effect.forkIn(scope),
    );
  });

  return { start, sweepOnce } satisfies ExternalSessionWatcher["Service"];
});

export const layer = Layer.effect(ExternalSessionWatcher, make);

export const layerProvided = layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      RuntimeLayer.layerEventSink,
      ProviderSessionRuntime.layer,
      ThreadCommandExecutor.layer,
      IdAllocator.layer,
    ),
  ),
);

export const layerExternalStatusRoute = HttpRouter.add(
  "GET",
  "/api/custom/external-status",
  Effect.sync(() => HttpServerResponse.jsonUnsafe(latestStatusSnapshot)),
);

export const layerSubProjectsRoute = HttpRouter.add(
  "GET",
  "/api/custom/subprojects",
  Effect.sync(() => {
    const byWorkspaceRoot = readCachedSubProjects();
    return HttpServerResponse.jsonUnsafe({ byWorkspaceRoot });
  }),
);

export const layerCustomRoutes = Layer.mergeAll(layerExternalStatusRoute, layerSubProjectsRoute);
