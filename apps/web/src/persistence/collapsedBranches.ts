export const COLLAPSED_BRANCHES_STORAGE_KEY = "adhd-brainstorm:collapsed-branches:v1";
export const COLLAPSED_BRANCHES_SCHEMA_VERSION = 1 as const;
export const MAX_PERSISTED_COLLAPSED_WORKSPACES = 64;
export const MAX_PERSISTED_COLLAPSED_IDS_PER_WORKSPACE = 2_000;

const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export interface PersistedCollapsedBranchesStore {
  readonly version: typeof COLLAPSED_BRANCHES_SCHEMA_VERSION;
  readonly byWorkspace: Readonly<Record<string, readonly string[]>>;
}

function createEmptyWorkspaceMap(): Record<string, string[]> {
  return Object.create(null) as Record<string, string[]>;
}

function resolveStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) {
    return storage;
  }
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isValidNonEmptyId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !FORBIDDEN_OBJECT_KEYS.has(value);
}

/**
 * Sanitizes an untrusted list/iterable of collapsed node IDs into a deduplicated array
 * capped at `MAX_PERSISTED_COLLAPSED_IDS_PER_WORKSPACE`.
 */
export function sanitizeCollapsedBranchIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (!isValidNonEmptyId(item) || seen.has(item)) {
      continue;
    }
    seen.add(item);
    result.push(item);
    if (result.length >= MAX_PERSISTED_COLLAPSED_IDS_PER_WORKSPACE) {
      break;
    }
  }
  return result;
}

function normalizeStore(parsed: unknown): Record<string, string[]> {
  if (typeof parsed !== "object" || parsed === null) {
    return createEmptyWorkspaceMap();
  }
  const record = parsed as Record<string, unknown>;
  if (record.version !== COLLAPSED_BRANCHES_SCHEMA_VERSION) {
    return createEmptyWorkspaceMap();
  }
  const rawByWorkspace = record.byWorkspace;
  if (
    typeof rawByWorkspace !== "object" ||
    rawByWorkspace === null ||
    Array.isArray(rawByWorkspace)
  ) {
    return createEmptyWorkspaceMap();
  }

  const sanitized = createEmptyWorkspaceMap();
  const rawMap = rawByWorkspace as Record<string, unknown>;
  for (const workspaceId of Object.keys(rawMap)) {
    if (!Object.hasOwn(rawMap, workspaceId)) {
      continue;
    }
    if (!isValidNonEmptyId(workspaceId) || FORBIDDEN_OBJECT_KEYS.has(workspaceId)) {
      continue;
    }
    const ids = sanitizeCollapsedBranchIds(rawMap[workspaceId]);
    if (ids.length > 0) {
      sanitized[workspaceId] = ids;
    }
  }
  return sanitized;
}

function enforceWorkspaceCap(byWorkspace: Record<string, string[]>): Record<string, string[]> {
  const keys = Object.keys(byWorkspace);
  if (keys.length <= MAX_PERSISTED_COLLAPSED_WORKSPACES) {
    return byWorkspace;
  }
  const keptKeys = keys.slice(keys.length - MAX_PERSISTED_COLLAPSED_WORKSPACES);
  const capped = createEmptyWorkspaceMap();
  for (const key of keptKeys) {
    if (!Object.hasOwn(byWorkspace, key)) {
      continue;
    }
    const ids = byWorkspace[key];
    if (ids && ids.length > 0) {
      capped[key] = ids;
    }
  }
  return capped;
}

function writeStore(byWorkspace: Record<string, string[]>, storage?: Storage | null): void {
  const target = resolveStorage(storage);
  if (!target) {
    return;
  }
  try {
    const capped = enforceWorkspaceCap(byWorkspace);
    if (Object.keys(capped).length === 0) {
      target.removeItem(COLLAPSED_BRANCHES_STORAGE_KEY);
      return;
    }
    const payload: PersistedCollapsedBranchesStore = {
      version: COLLAPSED_BRANCHES_SCHEMA_VERSION,
      byWorkspace: capped,
    };
    target.setItem(COLLAPSED_BRANCHES_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Gracefully ignore QuotaExceededError / private browsing / storage security errors.
  }
}

/**
 * Loads all per-workspace collapsed branch IDs from device-local `localStorage`.
 * Returns a null-prototype empty map on SSR, corrupted JSON, version mismatch, or storage errors.
 */
export function loadAllCollapsedBranches(storage?: Storage | null): Record<string, string[]> {
  const target = resolveStorage(storage);
  if (!target) {
    return createEmptyWorkspaceMap();
  }
  try {
    const raw = target.getItem(COLLAPSED_BRANCHES_STORAGE_KEY);
    if (!raw) {
      return createEmptyWorkspaceMap();
    }
    const parsed: unknown = JSON.parse(raw);
    return normalizeStore(parsed);
  } catch {
    return createEmptyWorkspaceMap();
  }
}

/**
 * Loads the sanitized collapsed node ID list for a single workspace.
 */
export function loadCollapsedBranchesForWorkspace(
  workspaceId: string | null | undefined,
  storage?: Storage | null,
): string[] {
  if (!isValidNonEmptyId(workspaceId)) {
    return [];
  }
  const all = loadAllCollapsedBranches(storage);
  return Object.hasOwn(all, workspaceId) ? (all[workspaceId] ?? []) : [];
}

/**
 * Persists the collapsed node IDs for a single workspace without clobbering other workspaces.
 * Deletes the workspace entry when `collapsedIds` is empty to keep local storage compact.
 */
export function saveCollapsedBranchesForWorkspace(
  workspaceId: string,
  collapsedIds: Iterable<string>,
  storage?: Storage | null,
): void {
  if (!isValidNonEmptyId(workspaceId)) {
    return;
  }
  const sanitizedIds = sanitizeCollapsedBranchIds(Array.from(collapsedIds));
  const current = loadAllCollapsedBranches(storage);

  // Re-insert the updated workspace at the end so `enforceWorkspaceCap` keeps recent entries.
  const next = createEmptyWorkspaceMap();
  for (const key of Object.keys(current)) {
    if (!Object.hasOwn(current, key) || key === workspaceId) {
      continue;
    }
    const value = current[key];
    if (value && value.length > 0) {
      next[key] = value;
    }
  }
  if (sanitizedIds.length > 0) {
    next[workspaceId] = sanitizedIds;
  }

  writeStore(next, storage);
}

/**
 * Removes persisted collapsed branch state for a single workspace (e.g. when a workspace is deleted).
 */
export function removeCollapsedBranchesForWorkspace(
  workspaceId: string,
  storage?: Storage | null,
): void {
  if (!isValidNonEmptyId(workspaceId)) {
    return;
  }
  const current = loadAllCollapsedBranches(storage);
  if (!Object.hasOwn(current, workspaceId)) {
    return;
  }
  const next = createEmptyWorkspaceMap();
  for (const key of Object.keys(current)) {
    if (!Object.hasOwn(current, key) || key === workspaceId) {
      continue;
    }
    const value = current[key];
    if (value && value.length > 0) {
      next[key] = value;
    }
  }
  writeStore(next, storage);
}

/**
 * Clears all device-local collapsed branch records (e.g. on logout or account switch).
 */
export function clearCollapsedBranches(storage?: Storage | null): void {
  const target = resolveStorage(storage);
  if (!target) {
    return;
  }
  try {
    target.removeItem(COLLAPSED_BRANCHES_STORAGE_KEY);
  } catch {
    // Gracefully ignore storage errors.
  }
}
