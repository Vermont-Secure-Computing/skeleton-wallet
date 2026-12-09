/**
 * Pending-promise registry keyed by requestId / envelopeId.
 * Lives in the page, so it survives the popup window opening and closing.
 */
export class PendingRegistry<T> {
  private map = new Map<string, (v: T) => void>();

  wait(id: string): Promise<T> {
    return new Promise<T>((resolve) => this.map.set(id, resolve));
  }

  settle(id: string, value: T): boolean {
    const r = this.map.get(id);
    if (!r) return false;
    this.map.delete(id);
    r(value);
    return true;
  }

  drop(id: string) {
    this.map.delete(id);
  }

  has(id: string) {
    return this.map.has(id);
  }
}
