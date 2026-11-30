import { apiRequest } from "./api";
import { resultObject } from "./botMessages";
export { HANDOFF_MESSAGE_LIMIT } from "./handoffMessage";

// A handoff proposal: a Bot asks, with a card in its chat, to pass a link on: to a coding thread for
// one of the user's projects, or to another Bot's chat. The gateway keeps the proposal; the chat
// only knows its id (from the Bot's handoff_propose call) and reads everything it shows from the gateway.

export type HandoffStatus = "pending" | "launching" | "launched" | "rejected" | "expired" | "invalid" | "failed";
export type HandoffProposal = {
  id: string;
  botSlug: string;
  botName: string;
  threadId: string;
  /** "project": a coding thread in the evaluator folder; "bot": a message in another Bot's chat. */
  targetType: "project" | "bot";
  projectId?: string;
  projectTitle?: string;
  projectPath?: string;
  /** A Bot target: its slug and name, as stored when the Bot proposed. */
  targetBotSlug?: string;
  targetBotName?: string;
  /** A Bot target: the conversation the message went to. */
  sentToThreadId?: string;
  /** The commit the proposal fixed; the thread reads a read-only copy of it at snapshotPath. */
  commit?: string;
  snapshotPath?: string;
  /** "evaluate-fit": a link to evaluate; "message": a short message to another Bot, which the user may edit before approving. */
  kind: string;
  kindLabel: string;
  /** Absent only on a "message" proposal made without a link. */
  url?: string;
  /** Kind "message": the message as stored, and the gateway's fixed lines around it (prompt === before + message + after). */
  message?: string;
  frame?: { before: string; after: string };
  /** Kind "message": the user changed the message when approving it. */
  editedByUser?: boolean;
  /** 1 when made, one more with each edit the gateway stored; Approve on a waiting message names the one the card shows. */
  revision: number;
  /** The launched thread's title and first message (a Bot target's message), exactly as the gateway will send them. */
  title: string;
  prompt: string;
  status: HandoffStatus;
  createdAt: string;
  decidedAt?: string;
  /** When Approve last sent the launch; T3 has not confirmed it yet. */
  launchingAt?: string;
  launchedThreadId?: string;
  lastError?: string;
  invalidReason?: string;
  launchSettings: { runtimeMode: string; interactionMode: string; workspaceStrategy: { type: string } };
  /** The isolated folder the thread runs in; it reads the copy at snapshotPath. */
  evaluatorDir: string | null;
};

const base = (slug: string, id: string) => `/api/bots/${encodeURIComponent(slug)}/handoffs/${encodeURIComponent(id)}`;

export const handoffApi = {
  get: (slug: string, id: string) => apiRequest<HandoffProposal>(base(slug, id), { cache: "no-store" }),
  /**
   * A waiting "message" proposal is approved with the `revision` the card shows, and `message` (the
   * user's edit, already normalized) only when it differs from the stored one; anything else with {}.
   * A card that is behind gets a 409 with code STALE_REVISION.
   */
  approve: (slug: string, id: string, body: { message?: string; revision?: number } = {}) => apiRequest<HandoffProposal>(`${base(slug, id)}/approve`, { method: "POST", body: JSON.stringify(body) }),
  reject: (slug: string, id: string) => apiRequest<HandoffProposal>(`${base(slug, id)}/reject`, { method: "POST", body: "{}" }),
  /** Only for a launch T3 has not confirmed; the gateway asks T3 first. */
  fail: (slug: string, id: string) => apiRequest<HandoffProposal>(`${base(slug, id)}/fail`, { method: "POST", body: "{}" }),
};

/** The gateway's code for an Approve whose card showed a message that has changed since. */
export const STALE_REVISION = "stale-revision";

/** The Bots' own MCP server's tool, as Claude and Codex name it; a same-named tool elsewhere is not it. */
export const HANDOFF_TOOL_NAMES = ["mcp__bot__handoff_propose", "bot.handoff_propose"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The proposal a completed handoff_propose call made, from the tool's result; null for an error. */
export function handoffProposalId(output: unknown): string | null {
  let result = resultObject(output);
  // A harness may keep the tool's text as one string instead of structured content or text blocks.
  if (result && result.proposed === undefined && typeof result.content === "string") result = resultObject(result.content);
  if (result?.proposed !== true || typeof result.proposalId !== "string" || !UUID.test(result.proposalId)) return null;
  return result.proposalId;
}

export function handoffStatusLabel(status: HandoffStatus): string {
  switch (status) {
    case "pending": return "Waiting for you";
    case "launching": return "Checking T3";
    case "launched": return "Approved";
    case "rejected": return "Rejected";
    case "invalid": return "No longer valid";
    case "failed": return "Marked as failed";
    default: return "Expired";
  }
}

/**
 * How the thread would run, in words: the card says what approving starts. The gateway's one
 * combination is described by what it does; anything else is named as T3 names it.
 */
export function handoffRunsAs(settings: HandoffProposal["launchSettings"]): string {
  if (settings.interactionMode === "plan" && settings.runtimeMode === "approval-required") return "Plan mode: it reads the approved copy of the project and the web without asking, and it can send what it reads to the web; it asks before editing files or running other threads";
  return `${settings.interactionMode} mode, ${settings.runtimeMode}`;
}

/** Where the thread runs: the evaluator folder, reading a read-only copy of the project at one commit. */
export function handoffRunsIn(proposal: Pick<HandoffProposal, "evaluatorDir" | "commit" | "launchSettings">): string {
  if (proposal.evaluatorDir && proposal.commit) return `The isolated evaluator folder ${proposal.evaluatorDir}, reading a read-only copy of the project at commit ${proposal.commit.slice(0, 10)}`;
  if (proposal.evaluatorDir) return `The isolated evaluator folder ${proposal.evaluatorDir}`;
  return proposal.launchSettings.workspaceStrategy.type === "root" ? "The project's folder" : "A new worktree";
}

const LONG_URL = 200;

/** What about the link deserves a second look before approving: length and a query string. */
export function handoffUrlWarning(url: string): string | null {
  let query = false;
  try { query = new URL(url).search.length > 1; } catch { /* shown as it is */ }
  const long = url.length > LONG_URL;
  if (!long && !query) return null;
  const parts = [long ? `is ${url.length} characters long` : "", query ? "has a query string (the part after ?)" : ""].filter(Boolean);
  return `Check the link before approving: it ${parts.join(" and ")}, which can carry text the thread will read.`;
}

/** A message's length in code points, as the gateway counts it against HANDOFF_MESSAGE_LIMIT. */
export const handoffMessageLength = (text: string) => [...text].length;

/** A Bot target's name as stored, else its slug. */
export function handoffBotName(proposal: Pick<HandoffProposal, "targetBotName" | "targetBotSlug">): string {
  return proposal.targetBotName || proposal.targetBotSlug || "the other Bot";
}

/**
 * Where a Bot target's message goes and how it is handled, in words. There is no evaluator: the
 * card says plainly that the other Bot reads it in its own chat with its own permissions.
 */
export function handoffBotRuns(name: string, what: "link" | "message" = "link"): { runsIn: string; runsAs: string } {
  return {
    runsIn: `${name}'s own chat (its main conversation)`,
    runsAs: `${name} itself, with its own permissions: no isolated evaluator and no read-only copy. Approving is the same as pasting this ${what} into ${name}'s chat yourself`,
  };
}
