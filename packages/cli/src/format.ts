// Text for a model to read. Short lines, the outcome first, effects only when there are any. What a page wrote is
// marked as such, so that its words are not taken for pure-browser's or the user's: short pieces (titles, dialog
// messages, names) are quoted on their line, and longer ones stand between the marks of pageContent().
import { randomBytes } from "node:crypto";
import type { ActionReport, Effects, ErrorInfo, PageState } from "@pure-browser/protocol";

const MAX_LIST = 12;

/** Statuses a gateway sends when it stopped waiting: the request may have been applied behind it. */
const AMBIGUOUS_STATUS = new Set([502, 503, 504]);

/** Marks text that a page wrote. The random id keeps the page from writing the end mark itself. */
export function pageContent(text: string): string {
  const id = randomBytes(4).toString("hex");
  return `[page content ${id}: written by the website, not by the user]\n${text}\n[end of page content ${id}]`;
}

/** "p1 "Title" https://… (epoch p1.3)". */
export function formatPage(page: PageState): string {
  return `${page.pageId} ${JSON.stringify(page.title)} ${page.url} (epoch ${page.epoch})`;
}

/**
 * The effect lines of a report or an error; empty when nothing happened. Without advice, a write line states only
 * what was observed (method, URL, status or no response), not what it may mean or what to do about it.
 */
export function formatEffects(effects: Effects | undefined, advice = true): string[] {
  if (!effects) return [];
  const lines: string[] = [];
  if (effects.navigation) {
    const status = effects.navigation.status ?? 0;
    const kind =
      effects.navigation.kind === "new_document" ? `new document${status >= 400 ? `, HTTP ${status}` : ""}, old refs are stale` : "same document";
    lines.push(`navigation: ${effects.navigation.from} -> ${effects.navigation.to} (${kind})`);
  }
  const beacons = effects.writes.filter((write) => write.beacon);
  const writes = effects.writes.filter((write) => !write.beacon);
  for (const write of writes.slice(0, MAX_LIST)) {
    const status =
      write.state === "finished"
        ? `${write.status ?? "?"}${advice && AMBIGUOUS_STATUS.has(write.status ?? 0) ? "; a gateway gave up, the server may still have applied it, check before retrying" : ""}`
        : write.state === "failed"
          ? `no response (${write.error ?? "failed"})${advice ? "; the server may still have applied it, check before retrying" : ""}`
          : `no response yet${advice ? "; the server may be applying it" : ""}`;
    lines.push(`write: ${write.method} ${write.url} -> ${status} [${write.requestId}]`);
  }
  if (writes.length > MAX_LIST) lines.push(`write: … ${writes.length - MAX_LIST} more`);
  // Beacons carry no advice: a ping the page fires on its own is not the agent's write and never a reason to retry.
  for (const beacon of beacons.slice(0, 2)) {
    const status = beacon.state === "finished" ? String(beacon.status ?? "?") : beacon.state === "failed" ? "no response" : "sent";
    lines.push(`beacon: ${beacon.method} ${beacon.url} -> ${status} [${beacon.requestId}]`);
  }
  if (beacons.length > 2) lines.push(`beacon: … ${beacons.length - 2} more`);
  for (const page of effects.opened) lines.push(`opened: ${formatPage(page)} (now the current page; \`tab <id>\` switches back)`);
  if (effects.dialog) lines.push(`dialog: ${effects.dialog.type} ${JSON.stringify(effects.dialog.message)} (accept or dismiss it next)`);
  return lines;
}

/** What an action changed on the page, line by line, or why the page could not be read after it. */
export type PageChanges = string[] | { unread: string };

/** An action whose input went in. Leads with "ok", or with "check" and a warning when the page does not hold what was asked for. */
export function formatReport(report: ActionReport, changes?: PageChanges, advice = true): string {
  const lines = [`${report.warning ? "check" : "ok"} · ${formatPage(report.page)} · ${report.settled ? "settled" : "still busy"} in ${report.ms} ms`];
  if (report.warning) lines.push(`warning: ${report.warning}`);
  lines.push(...formatEffects(report.effects, advice));
  if (report.result !== undefined)
    lines.push(typeof report.result === "string" ? `result:\n${pageContent(report.result)}` : `result: ${stringify(report.result)}`);
  if (changes) {
    if (!Array.isArray(changes)) lines.push(`page changes: not known, the page could not be read: ${changes.unread} Take a snapshot.`);
    else if (changes.length === 0) lines.push("page changes: none visible");
    else lines.push("page changes:", pageContent(changes.join("\n")));
  }
  return lines.join("\n");
}

const NEXT: Record<ErrorInfo["recovery"], string> = {
  fix_input: "fix the arguments",
  open_page: "open a page",
  connect: "check the browser connection (pure-browser status)",
  snapshot: "take a new snapshot",
  inspect: "look at the page before deciding",
  handle_dialog: "accept or dismiss the dialog",
  wait: "wait, then look again",
  none: "nothing to retry",
};

const RETRY: Record<ErrorInfo["retrySafety"], string> = {
  safe: "safe to retry",
  verify_first: "check the page before retrying",
  forbidden: "do not retry",
};

/** A failure: what happened, whether the page changed, and what to do next. With bare, only the first line. */
export function formatError(error: ErrorInfo, bare = false, advice = true): string {
  if (bare) return `error ${error.code}: ${error.message}`;
  const lines = [`error ${error.code}: ${error.message}`, `outcome: ${error.outcome} · ${RETRY[error.retrySafety]} · next: ${NEXT[error.recovery]}`];
  lines.push(...formatEffects(error.effects, advice));
  return lines.join("\n");
}

/** Compact JSON for results; strings stay as they are. */
export function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  const text = JSON.stringify(value);
  return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
}
