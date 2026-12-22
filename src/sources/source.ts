/** Somewhere a full snapshot of every sign can come from. */
export interface SnapshotSource {
  /** All pages of one snapshot, in order. Never a partial snapshot: a failed page rejects. */
  fetchPages(): Promise<unknown[]>;
}
