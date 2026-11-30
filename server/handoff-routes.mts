// The app's side of handoff proposals (behind the normal login): the card in a Bot's chat reads
// one, and the user approves or rejects it.
//   GET  /api/bots/:slug/handoffs                 this Bot's proposals, newest first
//   GET  /api/bots/:slug/handoffs/:id             one proposal, with the exact message it would send
//   POST /api/bots/:slug/handoffs/:id/approve     launch the stored message as a T3 thread; body {} or,
//                                                 for a waiting "message" proposal, { "revision": <the
//                                                 revision the card showed>, "message"?: "<the user's edit>" }
//   POST /api/bots/:slug/handoffs/:id/reject
//   POST /api/bots/:slug/handoffs/:id/fail        the user marks a launch T3 never confirmed as failed
// The only edit is the user's, of a message, inside Approve: it is stored and sent in one step, so
// what was stored is what is shown and what is launched.
import type { IncomingHttpHeaders } from "node:http";
import type { HandoffApproval, HandoffProposal, Handoffs } from "./handoff.mts";

export type HandoffRequest = { method?: string; headers: IncomingHttpHeaders };

const LISTED = 30;

const APPROVE_FIELDS = ["message", "revision"];

export function createHandoffRoutes<Req extends HandoffRequest, Res>({ handoffs, botExists, onDecided = () => {}, send, readBody, requireJson, checkOrigin, log = () => {} }: {
  handoffs: Handoffs;
  botExists: (slug: string) => Promise<boolean>;
  /** The card was answered (approved, rejected or marked failed), here or on another device. */
  onDecided?: (proposal: HandoffProposal) => unknown;
  send: (res: Res, status: number, body: unknown, headers?: Record<string, string>) => void;
  /** The request's JSON body ({} when empty). */
  readBody: (req: Req) => Promise<unknown>;
  requireJson: (req: Req) => void;
  checkOrigin: (req: Req) => boolean;
  log?: (line: string) => void;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    /** True when it answered the request. */
    async handle(req: Req, res: Res, url: URL): Promise<boolean> {
      const match = url.pathname.match(/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/handoffs(?:\/([0-9a-f-]{36})(?:\/(approve|reject|fail))?)?$/);
      if (!match) return false;
      const [, slug, id, action] = match;
      const method = req.method ?? "GET";
      try {
        if (method !== "GET") {
          requireJson(req);
          if (!checkOrigin(req)) return send(res, 403, { error: "forbidden origin" }), true;
        }
        if (!(await botExists(slug))) return send(res, 404, { error: "Bot not found" }), true;
        if (!id && method === "GET") {
          const proposals = (await handoffs.list(slug)).slice(0, LISTED).map(handoffs.view);
          return send(res, 200, { proposals }, noStore), true;
        }
        if (id && !action && method === "GET") return send(res, 200, handoffs.view(await handoffs.get(slug, id)), noStore), true;
        if (id && action && method === "POST") {
          let proposal: HandoffProposal;
          if (action === "approve") {
            const body = await readBody(req);
            if (!body || typeof body !== "object" || Array.isArray(body)) return send(res, 400, { error: "The body must be a JSON object." }), true;
            const extra = Object.keys(body).filter((key) => !APPROVE_FIELDS.includes(key));
            if (extra.length) return send(res, 400, { error: `Unknown field: ${extra.join(", ")}. Approve takes only message and revision.` }), true;
            proposal = await handoffs.approve(slug, id, body as HandoffApproval);
          } else {
            proposal = action === "fail" ? await handoffs.fail(slug, id) : await handoffs.reject(slug, id);
          }
          log(`handoff: ${proposal.id} of bot ${slug} ${proposal.status}`);
          await Promise.resolve(onDecided(proposal)).catch(() => {});
          return send(res, 200, handoffs.view(proposal), noStore), true;
        }
        return send(res, 405, { error: "method not allowed" }), true;
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (!status) throw error;
        // `code` names an error the app acts on (a card that is behind reads the proposal again).
        const code = (error as { code?: unknown }).code;
        return send(res, status, { error: (error as Error).message, ...(typeof code === "string" ? { code } : {}) }), true;
      }
    },
  };
}
