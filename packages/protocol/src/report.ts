// What a successful command returns: the page it left behind and the effects observed while it ran. Effects are
// how an agent verifies an action cheaply: "POST /api/orders -> 201" says more than a screenshot.

/** A page (tab) as callers see it. `epoch` changes on every new document; refs from an older epoch are stale. */
export interface PageState {
  pageId: string;
  url: string;
  title: string;
  epoch: string;
}

/** One request the page sent while a command ran. */
export interface RequestEffect {
  method: string;
  url: string;
  /** `pending` when the request had not finished by the time the command returned. */
  state: "finished" | "failed" | "pending";
  status?: number;
  /** Network error text for failed requests, for example `net::ERR_CONNECTION_RESET`. */
  error?: string;
  /** Pass to `network body` to read the response. */
  requestId: string;
  /**
   * Sent with `navigator.sendBeacon` or `<a ping>`: fire-and-forget, nearly always analytics. Reported, apart from the
   * page's own writes, so that an agent does not take a tracking ping for a change it made.
   */
  beacon?: true;
}

/** Everything observed between the start of a command's dispatch and the end of its settle window. */
export interface Effects {
  /** A navigation of the page's main frame. */
  navigation?: {
    from: string;
    to: string;
    kind: "new_document" | "same_document";
    /** The HTTP status of the new document, when its response was seen: a 404 page still renders. */
    status?: number;
  };
  /** Pages (popups, target=_blank) the command opened. */
  opened: PageState[];
  /** A JavaScript dialog that opened and is still waiting. */
  dialog?: { type: "alert" | "confirm" | "prompt" | "beforeunload"; message: string };
  /** Requests that can change server state: every method except GET, HEAD and OPTIONS. */
  writes: RequestEffect[];
  /** How many fetch/XHR reads (GET, HEAD) started. Counted, not listed, to keep reports small. */
  reads: number;
}

/** The reply to a command that acts on a page (click, fill, press, select, scroll, goto, back, ...). */
export interface ActionReport {
  page: PageState;
  effects: Effects;
  /** False when the page was still busy (network or navigation) at the end of the settle budget. */
  settled: boolean;
  /** Wall time of the whole command in milliseconds. */
  ms: number;
  /** Command-specific result: the value a field holds after `fill`, the option `select` chose, a script's return value. */
  result?: unknown;
  /** The input went in, but the page does not hold what was asked for (a field cut the text), or that could not be read. */
  warning?: string;
}

/** An empty effects record. */
export function noEffects(): Effects {
  return { opened: [], writes: [], reads: 0 };
}
