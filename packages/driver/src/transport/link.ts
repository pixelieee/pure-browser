// What the two transports over a socket share: the calls that wait for an answer, who listens, and how it all ends.
import { type CdpEvent, type OpenedTarget, type Settlers, TransportError, limited } from "./transport.js";

/** `Scope`: what a call belongs to, so that it can be ended with that. */
export abstract class Link<Scope> {
  private nextId = 1;
  private readonly pending = new Map<number, Settlers & { scope: Scope }>();
  private readonly events = new Set<(event: CdpEvent) => void>();
  private readonly opened = new Set<(target: OpenedTarget) => void>();
  private readonly gone = new Set<(targetId: string, reason: string) => void>();
  private closed = false;

  onEvent(listener: (event: CdpEvent) => void): () => void {
    this.events.add(listener);
    return () => this.events.delete(listener);
  }

  onPageOpened(listener: (target: OpenedTarget) => void): () => void {
    this.opened.add(listener);
    return () => this.opened.delete(listener);
  }

  onPageGone(listener: (targetId: string, reason: string) => void): () => void {
    this.gone.add(listener);
    return () => this.gone.delete(listener);
  }

  isClosed(): boolean {
    return this.closed;
  }

  /** The targets of the pages that are still attached, when the connection ends. They are forgotten with that. */
  protected abstract takePages(): string[];

  /** Writes one call with an id of its own, and waits for its answer. `what` names it in a timeout. */
  protected ask(scope: Scope, what: string, timeoutMs: number, write: (id: number) => void): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { ...limited({ resolve, reject }, what, timeoutMs, () => this.pending.delete(id)), scope });
      write(id);
    });
  }

  /** The answer to a call; one that nobody waits for any more is passed over. */
  protected answer(id: number, outcome: TransportError | { result: unknown }): void {
    const call = this.pending.get(id);
    if (!call) return;
    this.pending.delete(id);
    if (outcome instanceof TransportError) call.reject(outcome);
    else call.resolve(outcome.result ?? {});
  }

  /** Ends the calls of these scopes: what they belong to is gone. */
  protected drop(belongs: (scope: Scope) => boolean, reason: string): void {
    for (const [id, call] of this.pending) {
      if (!belongs(call.scope)) continue;
      this.pending.delete(id);
      call.reject(new TransportError("closed", reason));
    }
  }

  protected tellEvent(event: CdpEvent): void {
    for (const listener of this.events) listener(event);
  }

  protected tellOpened(target: OpenedTarget): void {
    for (const listener of this.opened) listener(target);
  }

  protected tellGone(targetId: string, reason: string): void {
    for (const listener of this.gone) listener(targetId, reason);
  }

  /** The connection has ended: every call and every page with it. False when that was known already. */
  protected shutdown(reason: string): boolean {
    if (this.closed) return false;
    this.closed = true;
    this.drop(() => true, reason);
    for (const targetId of this.takePages()) this.tellGone(targetId, reason);
    return true;
  }
}
