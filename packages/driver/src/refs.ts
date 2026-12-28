// RefTable: short element references ("e12") handed to callers in snapshots. A ref names one DOM node in one session
// and is valid for one document epoch: after a navigation every old ref is stale. Within an epoch the same node keeps
// the same ref across snapshots, so a caller can diff two snapshots by ref. A number is never given out twice in a
// session, on any page, so an old ref is either refused or still names the element it was read on.
import { PureBrowserError } from "./errors.js";

/** Where a ref points. */
export interface RefTarget {
  sessionId: string;
  backendNodeId: number;
}

/** Numbers refs. Shared by every page of a session, so that a ref read on one page is not a different element on another. */
export class RefCounter {
  private last = 0;

  /** The next unused number. */
  take(): number {
    return ++this.last;
  }

  /** True when the number was given out before. */
  issued(number: number): boolean {
    return number >= 1 && number <= this.last;
  }
}

/** The refs of one page. */
export class RefTable {
  private epoch = "";
  private readonly byRef = new Map<string, RefTarget>();
  private readonly byNode = new Map<string, string>();

  constructor(private readonly counter = new RefCounter()) {}

  /** Drops every ref when the epoch changes; a no-op for the current epoch. */
  setEpoch(epoch: string): void {
    if (epoch === this.epoch) return;
    this.epoch = epoch;
    this.byRef.clear();
    this.byNode.clear();
  }

  /** Drops the refs into one session: an out-of-process frame that loaded a new document, whose nodes may reuse ids. */
  dropSession(sessionId: string): void {
    for (const [ref, target] of this.byRef) {
      if (target.sessionId !== sessionId) continue;
      this.byRef.delete(ref);
      this.byNode.delete(`${sessionId}:${target.backendNodeId}`);
    }
  }

  /** The ref for a node, creating one the first time the node is seen in this epoch. */
  refFor(sessionId: string, backendNodeId: number): string {
    const key = `${sessionId}:${backendNodeId}`;
    const existing = this.byNode.get(key);
    if (existing) return existing;
    const ref = `e${this.counter.take()}`;
    this.byRef.set(ref, { sessionId, backendNodeId });
    this.byNode.set(key, ref);
    return ref;
  }

  /**
   * Resolves "e12" or "@e12". Throws STALE_REF when the caller's epoch is not the current one or the ref was read on an
   * earlier document or another page, REF_NOT_FOUND when it was never issued, INVALID_INPUT when it is not a ref at all.
   */
  resolve(ref: string, callerEpoch?: string): RefTarget {
    const name = ref.startsWith("@") ? ref.slice(1) : ref;
    if (!/^e\d+$/.test(name)) throw new PureBrowserError("INVALID_INPUT", `"${ref}" is not a ref. Refs look like e12; take one from a snapshot.`);
    if (callerEpoch !== undefined && callerEpoch !== this.epoch) {
      throw new PureBrowserError(
        "STALE_REF",
        `Ref ${name} belongs to an earlier document (epoch ${callerEpoch}); the page is now at epoch ${this.epoch}.`,
      );
    }
    const target = this.byRef.get(name);
    if (!target && this.counter.issued(Number(name.slice(1))))
      throw new PureBrowserError("STALE_REF", `Ref ${name} was read on an earlier document or another page, not on this one. Take a new snapshot.`);
    if (!target) throw new PureBrowserError("REF_NOT_FOUND", `No element has ref ${name} on this document. Take a new snapshot.`);
    return target;
  }

  /** True when the string looks like a ref rather than a CSS selector. */
  static isRef(value: string): boolean {
    return /^@?e\d+$/.test(value);
  }
}
