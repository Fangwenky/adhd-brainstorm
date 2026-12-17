/**
 * Minimal shared type definitions retained for existing imports after v0.4 merged
 * `AiBranchCard` and `NoteCard` into the unified `NoteCard` component.
 */
export interface AnchorLinkTarget {
  readonly targetNodeId: string;
  readonly quote: string;
  readonly startOffset?: number;
  readonly endOffset?: number;
  readonly anchorIndex: number;
}

export interface AvailableModelOption {
  readonly profileId: string;
  readonly name: string;
  readonly model: string;
}
