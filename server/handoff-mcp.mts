// handoff_propose on the Bots' own MCP server ("bot"): the one way a Bot that reads untrusted
// content can pass something on: a link to a coding project or to another Bot, or a short message
// to another Bot. The Bot is whoever its bearer says it is, the fields are closed (the only free
// text is a Bot target's message, which the user reads in full and may edit), and the tool only
// stores a proposal for the user to approve. A Bot with no entry in the allowlist is never shown
// the tool and cannot call it.
import {
  HANDOFF_KINDS, MAX_URL_LENGTH, MESSAGE_FOR_BOTS_ONLY, MESSAGE_FOR_MESSAGE_ONLY, MESSAGE_LIMIT, TARGET_LABEL_LIMIT, handoffTargetKey, normalizeHandoffMessage, normalizeHandoffUrl, oneLine,
  parseHandoffTarget, type HandoffCandidate, type HandoffKind, type HandoffProposal, type Handoffs,
} from "./handoff.mts";
import type { ExtraTools, McpAuth, ToolResult } from "./vault-mcp.mts";

export const HANDOFF_TOOL = "handoff_propose";
const FIELDS = ["target", "url", "kind", "threadId", "message"] as const;

const toolError = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
// The result also goes as structured content: T3 keeps that as an object, whatever it does with the text.
const toolJson = (value: Record<string, unknown>): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value });

/** "project:<id> (<title>)" or "bot:<slug> (<name>)", the name made one short line. */
const describe = (target: HandoffCandidate) => `${target.key} (${oneLine(target.label, TARGET_LABEL_LIMIT)})`;

export function handoffToolDefinition(targets: HandoffCandidate[]) {
  return {
    name: HANDOFF_TOOL,
    title: "Propose a handoff to a coding project or another Bot",
    description:
      "Propose passing something on, with one of two kinds. " +
      "evaluate-fit: have a link evaluated, by a new coding thread for one of the user's projects (project:...) or by another Bot in its own chat (bot:...); it takes a url and no message. " +
      `message: send another Bot (bot:... only, never a project) a short plain-text message of at most ${MESSAGE_LIMIT} characters, with an optional url; use it when the user asks you to pass a summary, a conclusion or a request to another Bot. ` +
      "You only propose: the user sees a card in this chat with the exact text that would be sent, reads the message in full and may edit it, and nothing is sent unless they approve it. " +
      "You cannot edit or cancel a proposal afterwards, and you are not told the outcome. Use it only when the user asks, once per link or message and target; then tell them the card is waiting. " +
      `Targets you may propose to: ${targets.map(describe).join("; ") || "none available right now"}.`,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        target: { type: "string", enum: targets.map((target) => target.key), description: "Where it goes: project:<T3 project id> for a coding thread that evaluates the link against that project (evaluate-fit only), or bot:<slug> for that Bot, in its own chat." },
        url: { type: "string", maxLength: MAX_URL_LENGTH, description: "The link, https only, with no username, password or port. Required for evaluate-fit, optional for message." },
        kind: { type: "string", enum: [...HANDOFF_KINDS], description: "evaluate-fit: evaluate whether this tool, library or idea fits the project (or the other Bot's work), or whether what it already has is enough. message: a short message to another Bot (Bot targets only)." },
        threadId: { type: "string", description: "The T3 thread id of the conversation you are running in (your active one is in AGENTS.md, or mainThreadId in .bot/bot.json). The card shows there." },
        message: { type: "string", maxLength: MESSAGE_LIMIT, description: `Kind message only: the plain text for the other Bot, at most ${MESSAGE_LIMIT} characters, no line that is only """. The user reads it in full and may edit it before it is sent.` },
      },
      required: ["target", "kind", "threadId"],
    },
  };
}

/**
 * The handoff tool for one caller, or null when that caller may not hand off at all: the legacy
 * shared bearer (it names no Bot) and any Bot without an allowlist entry.
 */
export function createHandoffTools({ handoffs, onProposed = () => {}, log = () => {} }: {
  handoffs: Handoffs;
  /** A new card is waiting (not called for a repeated proposal). */
  onProposed?: (proposal: HandoffProposal) => unknown;
  log?: (line: string) => void;
}) {
  return async function handoffTools(auth: McpAuth): Promise<ExtraTools | null> {
    const slug = auth.legacy ? null : auth.botSlug;
    if (!slug) return null;
    const targets = await handoffs.allowedTargets(slug);
    if (!targets) return null;
    return {
      tools: [handoffToolDefinition(targets)],
      instructions: "handoff_propose asks the user, with a card in your chat, to pass something on: a link to evaluate, to a coding thread for one of their projects or to another Bot's chat, or a short message to another Bot, which the user may edit. It is the only way you hand work to a project or to another Bot.",
      async call(name, args, { botFor }): Promise<ToolResult> {
        if (name !== HANDOFF_TOOL) return toolError(`Unknown tool ${name}`);
        try {
          const extra = Object.keys(args ?? {}).filter((key) => !(FIELDS as readonly string[]).includes(key));
          if (extra.length) return toolError(`Unknown field: ${extra.join(", ")}. handoff_propose takes only ${FIELDS.join(", ")}.`);
          const bot = await botFor(args.threadId) as { slug: string; name?: string };
          if (bot.slug !== slug) return toolError("That threadId belongs to another Bot.");
          if (!(HANDOFF_KINDS as readonly unknown[]).includes(args.kind)) return toolError(`kind must be one of: ${HANDOFF_KINDS.join(", ")}.`);
          // Asked again here: the list may have changed since this session listed its tools.
          const current = await handoffs.allowedTargets(slug) ?? [];
          if (typeof args.target !== "string" || !current.some((target) => target.key === args.target)) {
            log(`handoff: refused target for bot ${slug}`);
            return toolError(`target must be one of the targets you may propose to: ${current.map((target) => target.key).join(", ") || "none"}.`);
          }
          const kind = args.kind as HandoffKind;
          let url: string | undefined;
          let message: string | undefined;
          if (kind === "message") {
            if (parseHandoffTarget(args.target)?.type !== "bot") return toolError(MESSAGE_FOR_BOTS_ONLY);
            message = normalizeHandoffMessage(args.message);
            if (args.url !== undefined) url = normalizeHandoffUrl(args.url);
          } else {
            if (args.message !== undefined) return toolError(MESSAGE_FOR_MESSAGE_ONLY);
            url = normalizeHandoffUrl(args.url);
          }
          const { proposal, deduped } = await handoffs.propose({ bot: { slug, name: bot.name ?? slug }, threadId: args.threadId, target: args.target, kind, url, message });
          if (!deduped) {
            log(`handoff: bot ${slug} proposed ${proposal.kind} for ${handoffTargetKey(proposal)} (${proposal.id})`);
            await Promise.resolve(onProposed(proposal)).catch(() => {});
          }
          return toolJson({
            proposed: true,
            proposalId: proposal.id,
            status: "waiting-for-user",
            alreadyWaiting: deduped,
            note: "The user now sees a card in this chat to approve or reject. You cannot change or cancel it and you will not be told the outcome. Tell the user the card is waiting, and do not propose this again.",
          });
        } catch (error) {
          return toolError(String((error as { message?: unknown } | null)?.message ?? error));
        }
      },
    };
  };
}
