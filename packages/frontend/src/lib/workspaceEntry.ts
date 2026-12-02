export type WorkspaceEntry = 'chat' | 'sources' | 'studio' | 'notes';

export function readWorkspaceEntry(value: unknown): WorkspaceEntry | undefined {
  switch (value) {
    case 'chat':
    case 'sources':
    case 'studio':
    case 'notes':
      return value;
    default:
      return undefined;
  }
}
