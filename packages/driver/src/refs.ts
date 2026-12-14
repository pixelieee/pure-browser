// RefTable: short element references ("e12") handed to callers in snapshots. A ref names one DOM node in one session
// and is valid for one document epoch: after a navigation every old ref is stale. Within an epoch the same node keeps
// the same ref across snapshots, so a caller can diff two snapshots by ref.
import { WebhandError } from "./errors.js";

/** Where a ref points. */
export interface RefTarget {
  sessionId: string;
  backendNodeId: number;
}

/** The refs of one page. */
export class RefTable {
  private next = 1;
  private epoch = "";
  private readonly byRef = new Map<string, RefTarget>();
  private readonly byNode = new Map<string, string>();

  /** Drops every ref when the epoch changes; a no-op for the current epoch. */
  setEpoch(epoch: string): void {
    if (epoch === this.epoch) return;
    this.epoch = epoch;
    this.next = 1;
    this.byRef.clear();
    this.byNode.clear();
  }

  /** The ref for a node, creating one the first time the node is seen in this epoch. */
  refFor(sessionId: string, backendNodeId: number): string {
    const key = `${sessionId}:${backendNodeId}`;
    const existing = this.byNode.get(key);
    if (existing) return existing;
    const ref = `e${this.next++}`;
    this.byRef.set(ref, { sessionId, backendNodeId });
    this.byNode.set(key, ref);
    return ref;
  }

  /**
   * Resolves "e12" or "@e12". Throws STALE_REF when the caller's epoch is not the current one, REF_NOT_FOUND when
   * the ref was never issued in this epoch, INVALID_INPUT when it is not a ref at all.
   */
  resolve(ref: string, callerEpoch?: string): RefTarget {
    const name = ref.startsWith("@") ? ref.slice(1) : ref;
    if (!/^e\d+$/.test(name)) throw new WebhandError("INVALID_INPUT", `"${ref}" is not a ref. Refs look like e12; take one from a snapshot.`);
    if (callerEpoch !== undefined && callerEpoch !== this.epoch) {
      throw new WebhandError(
        "STALE_REF",
        `Ref ${name} belongs to an earlier document (epoch ${callerEpoch}); the page is now at epoch ${this.epoch}.`,
      );
    }
    const target = this.byRef.get(name);
    if (!target) throw new WebhandError("REF_NOT_FOUND", `No element has ref ${name} on this document. Take a new snapshot.`);
    return target;
  }

  /** True when the string looks like a ref rather than a CSS selector. */
  static isRef(value: string): boolean {
    return /^@?e\d+$/.test(value);
  }
}
