// A message to another Bot as the gateway stores it: an exact port of normalizeHandoffMessage in
// server/handoff.mts, so the card shows and counts what Approve sends and never sends a text the
// user did not see. No imports: the server's tests load this file and hold the two to the same
// answers. The gateway still checks every message itself.

/** The gateway's limit, in code points, as the gateway counts them. */
export const HANDOFF_MESSAGE_LIMIT = 800;
const DELIMITER = '"""';

/** The text with the gateway's cleaning applied, before any refusal: what the card counts. */
export function cleanHandoffMessage(input: string): string {
  return input
    .replace(/\r\n?/gu, "\n")
    .replace(/[\p{Zl}\p{Zp}]/gu, "\n")
    .replace(/\t/gu, " ")
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/[^\P{Cc}\n]/gu, "")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

/** Why the gateway refuses a cleaned text, in its own words; null when it takes it. */
export function handoffMessageProblem(text: string): string | null {
  if (!text) return "message must not be empty.";
  const length = [...text].length;
  if (length > HANDOFF_MESSAGE_LIMIT) return `message is ${length} characters long; the limit is ${HANDOFF_MESSAGE_LIMIT}. Shorten it.`;
  for (const line of text.split("\n").map((one) => one.trim())) {
    if (line === DELIMITER) return `message must not have a line that is only ${DELIMITER}.`;
    if (/^source conversation:/iu.test(line)) return 'message must not have a line that starts with "Source conversation:"; Threebot writes that line itself.';
    if (/^link:/iu.test(line)) return 'message must not have a line that starts with "Link:"; Threebot writes the link\'s line itself, from the url field.';
    if (/^from the bot "/iu.test(line)) return 'message must not have a line that starts with \'From the Bot "\'; Threebot writes that line itself.';
  }
  return null;
}

/** The message as the gateway would store it; throws the gateway's reason when it would refuse it. */
export function normalizeHandoffMessage(input: unknown): string {
  if (typeof input !== "string") throw new Error("message must be a string.");
  const text = cleanHandoffMessage(input);
  const problem = handoffMessageProblem(text);
  if (problem) throw new Error(problem);
  return text;
}
