import {
  type CanvasEdge,
  type CanvasNode,
  createWorkspace,
  createWorkspaceLink,
  isCanvasNodeKind,
  isNoteLikeKind,
  isThemeId,
  MOTION_TOKENS,
  type ProviderProfile,
  type SyncEdgeRecord,
  type SyncNodeRecord,
  type SyncWorkspaceLinkRecord,
  type SyncWorkspaceRecord,
  type Workspace,
  type WorkspaceLink,
} from "@adhd-brainstorm/shared";
import { IndexedDBStorage } from "../adapters/indexedDbStorage.js";
import { MemoryStorage } from "../adapters/memoryStorage.js";
import {
  type LocalEntityPurgeTarget,
  parseStoredAiNodeMeta,
  type StorageAdapter,
  type StoredAiNodeMeta,
  type SyncEntityWriteInput,
  syncEdgeRecordToCanvasEdge,
  syncNodeRecordToCanvasNode,
  syncProviderProfileToDomain,
} from "../adapters/storage.js";
import {
  createDemoDataset,
  DEMO_SEED_TIMESTAMP,
  DEMO_WORKSPACE_AGE_DAYS,
  type DemoDataset,
} from "../data/demoDataset.js";

export interface HydratedSpatialState {
  readonly isEmpty: boolean;
  readonly workspaces: Workspace[];
  readonly workspaceLinks: WorkspaceLink[];
  readonly workspaceContent: Record<string, { nodes: CanvasNode[]; edges: CanvasEdge[] }>;
  readonly providerProfiles: ProviderProfile[];
  readonly localSecretProfileIds: string[];
  readonly thinkingByNodeId: Record<string, string>;
  readonly pendingOutboxCount: number;
}

export function createDefaultWebStorage(): StorageAdapter {
  if (typeof globalThis.indexedDB !== "undefined") {
    return new IndexedDBStorage();
  }
  return new MemoryStorage();
}

export function workspaceToSyncInput(ws: Workspace): SyncEntityWriteInput<"workspaces"> {
  return {
    id: ws.id,
    title: ws.title,
    summary: ws.summary,
    x: ws.x,
    y: ws.y,
    theme_token: ws.themeToken,
    pinned: ws.pinned ? 1 : 0,
    default_card_kind: ws.defaultCardKind,
    viewport_json: JSON.stringify({
      x: ws.viewport.x,
      y: ws.viewport.y,
      zoom: ws.viewport.zoom,
      hub: ws.hub,
    }),
    created_at: ws.createdAt,
    updated_at: ws.updatedAt,
    deleted_at: ws.deletedAt,
  };
}

export function syncWorkspaceToDomain(
  record: SyncWorkspaceRecord,
  activeNodeCount: number,
  nowMs = Date.now(),
): Workspace {
  let viewport = { x: 0, y: 0, zoom: 0.78 };
  let hub = record.pinned !== 0;

  try {
    const parsed: unknown = JSON.parse(record.viewport_json);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      viewport = {
        x: typeof rec.x === "number" && Number.isFinite(rec.x) ? rec.x : 0,
        y: typeof rec.y === "number" && Number.isFinite(rec.y) ? rec.y : 0,
        zoom: typeof rec.zoom === "number" && Number.isFinite(rec.zoom) ? rec.zoom : 0.78,
      };
      if (typeof rec.hub === "boolean") {
        hub = rec.hub;
      }
    }
  } catch {
    // Keep defaults on malformed viewport_json.
  }

  const demoAge =
    record.updated_at === DEMO_SEED_TIMESTAMP ? DEMO_WORKSPACE_AGE_DAYS[record.id] : undefined;
  const ageDays =
    demoAge !== undefined
      ? demoAge
      : Math.max(0, (nowMs - record.updated_at) / (24 * 60 * 60 * 1000));

  return createWorkspace({
    id: record.id,
    title: record.title.trim().length > 0 ? record.title : "未命名画布",
    summary: record.summary,
    x: record.x,
    y: record.y,
    themeToken: isThemeId(record.theme_token) ? record.theme_token : "paper",
    pinned: record.pinned !== 0,
    defaultCardKind: isCanvasNodeKind(record.default_card_kind) ? record.default_card_kind : "note",
    viewport,
    hub,
    cardCount: Math.max(0, activeNodeCount),
    lastVisitedDaysAgo: Number.isFinite(ageDays) ? ageDays : 0,
    streaming: false,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    deletedAt: record.deleted_at,
  });
}

export function workspaceLinkToSyncInput(
  link: WorkspaceLink,
): SyncEntityWriteInput<"workspace_links"> {
  return {
    id: link.id,
    source_workspace_id: link.sourceWorkspaceId,
    target_workspace_id: link.targetWorkspaceId,
    label: link.label,
    weight: link.weight,
    created_at: link.createdAt,
    updated_at: link.updatedAt,
    deleted_at: link.deletedAt,
  };
}

export function syncWorkspaceLinkToDomain(record: SyncWorkspaceLinkRecord): WorkspaceLink {
  return createWorkspaceLink({
    id: record.id,
    sourceWorkspaceId: record.source_workspace_id,
    targetWorkspaceId: record.target_workspace_id,
    label: record.label,
    weight: record.weight,
    weak: record.weight <= MOTION_TOKENS.network.weakWeight + 0.15,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    deletedAt: record.deleted_at,
  });
}

export function canvasNodeToSyncInput(
  node: CanvasNode,
  extraAiMeta?: Partial<StoredAiNodeMeta>,
): SyncEntityWriteInput<"nodes"> {
  const validSourceSelection =
    node.sourceSelection && node.sourceSelection.sourceNodeId === node.parentId
      ? node.sourceSelection
      : null;

  const mergedSidecarAiMeta: StoredAiNodeMeta | undefined =
    node.aiMeta !== undefined
      ? {
          ...node.aiMeta,
          ...(extraAiMeta ?? {}),
        }
      : undefined;

  const baseSync = {
    id: node.id,
    workspace_id: node.workspaceId,
    parent_id: node.parentId,
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    title: node.title,
    prompt: node.prompt ?? "",
    content: node.content,
    summary: node.summary,
    source_selection_json: validSourceSelection ? JSON.stringify(validSourceSelection) : null,
    timeline_json: node.timeline !== undefined ? JSON.stringify(node.timeline) : null,
    ai_meta_json: mergedSidecarAiMeta !== undefined ? JSON.stringify(mergedSidecarAiMeta) : null,
    table_json: node.table !== undefined ? JSON.stringify(node.table) : null,
    is_root: node.isRoot ? 1 : 0,
    collapsed: node.collapsed ? 1 : 0,
    created_at: node.createdAt,
    updated_at: node.updatedAt,
    deleted_at: node.deletedAt,
  };

  if (isNoteLikeKind(node.kind)) {
    const aiMeta: StoredAiNodeMeta | undefined =
      mergedSidecarAiMeta ??
      (node.kind === "ai_branch"
        ? {
            ...node.aiMeta,
            ...(extraAiMeta ?? {}),
          }
        : undefined);
    return {
      ...baseSync,
      kind: node.kind,
      prompt: node.prompt ?? "",
      ai_meta_json: aiMeta !== undefined ? JSON.stringify(aiMeta) : null,
    };
  }

  if (node.kind === "table") {
    return {
      ...baseSync,
      kind: "table",
      table_json: JSON.stringify(node.table),
    };
  }

  return {
    ...baseSync,
    kind: "timeline_task",
    timeline_json: JSON.stringify(node.timeline),
  };
}

export function canvasEdgeToSyncInput(edge: CanvasEdge): SyncEntityWriteInput<"edges"> {
  return {
    id: edge.id,
    workspace_id: edge.workspaceId,
    source_node_id: edge.sourceNodeId,
    target_node_id: edge.targetNodeId,
    kind: edge.kind,
    label: edge.label,
    created_at: edge.createdAt,
    updated_at: edge.updatedAt,
    deleted_at: edge.deletedAt,
  };
}

const LEGACY_DEMO_SATELLITE_ID_RE = /^ws-\d+-\d+$/;
const LEGACY_WEAK_LINK_ID_RE = /^weak-link-\d+$/;
const LEGACY_SATELLITE_LINK_ID_RE = /^link-(?:ws-hub-\d+|ws-\d+-\d+)-ws-\d+-\d+$/;

function isPresetSatelliteNodeId(workspaceId: string, nodeId: string): boolean {
  return (
    nodeId === `${workspaceId}-root` ||
    nodeId === `${workspaceId}-b1` ||
    nodeId === `${workspaceId}-n1` ||
    nodeId === `${workspaceId}-tl1`
  );
}

function isPresetSatelliteEdgeId(workspaceId: string, edgeId: string): boolean {
  return edgeId === `${workspaceId}-e1` || edgeId === `${workspaceId}-e2`;
}

function isUntouchedLocalSeedRecord(record: {
  readonly updated_at: number;
  readonly deleted_at: number | null;
  readonly seq: number;
}): boolean {
  return (
    record.updated_at === DEMO_SEED_TIMESTAMP && record.deleted_at === null && record.seq === 0
  );
}

/**
 * v0.1.1 migration (Designer spec §2.2, P0-1 root-cause fix):
 * Scans ALL workspaces, links, nodes, and edges (`includeDeleted: true`) before removing any
 * legacy demo satellite (`ws-<i>-<j>`):
 * - If the satellite workspace OR ANY of its nodes, edges, or incident links was touched by the
 *   user (`updated_at !== DEMO_SEED_TIMESTAMP`, `deleted_at !== null`, `seq > 0`, or non-preset ID),
 *   the satellite and all of its contents/links are preserved completely intact!
 * - For confirmed untouched pure-local legacy satellites (`seq === 0` everywhere) and untouched
 *   pure-local legacy weak links, physically purges local rows via `purgeLocalEntities(...)`
 *   WITHOUT writing tombstones and WITHOUT enqueuing into `local_outbox`.
 */
export async function migrateLegacyDemoSatellites(storage: StorageAdapter): Promise<number> {
  const [allWorkspaces, allLinks, allNodes, allEdges] = await Promise.all([
    storage.listEntities("workspaces", { includeDeleted: true }),
    storage.listEntities("workspace_links", { includeDeleted: true }),
    storage.listEntities("nodes", { includeDeleted: true }),
    storage.listEntities("edges", { includeDeleted: true }),
  ]);

  const nodesByWs = new Map<string, SyncNodeRecord[]>();
  for (const node of allNodes) {
    const list = nodesByWs.get(node.workspace_id) ?? [];
    list.push(node);
    nodesByWs.set(node.workspace_id, list);
  }

  const edgesByWs = new Map<string, SyncEdgeRecord[]>();
  for (const edge of allEdges) {
    const list = edgesByWs.get(edge.workspace_id) ?? [];
    list.push(edge);
    edgesByWs.set(edge.workspace_id, list);
  }

  const linksByWs = new Map<string, SyncWorkspaceLinkRecord[]>();
  for (const link of allLinks) {
    const srcList = linksByWs.get(link.source_workspace_id) ?? [];
    srcList.push(link);
    linksByWs.set(link.source_workspace_id, srcList);

    if (link.target_workspace_id !== link.source_workspace_id) {
      const dstList = linksByWs.get(link.target_workspace_id) ?? [];
      dstList.push(link);
      linksByWs.set(link.target_workspace_id, dstList);
    }
  }

  const purgeOptions = {
    expectedUpdatedAt: DEMO_SEED_TIMESTAMP,
    onlyIfUntouchedSeed: true,
  } as const;

  const satelliteGroups: LocalEntityPurgeTarget[][] = [];
  const satelliteIncidentLinkIds = new Set<string>();

  for (const ws of allWorkspaces) {
    if (!LEGACY_DEMO_SATELLITE_ID_RE.test(ws.id)) {
      continue;
    }
    if (!isUntouchedLocalSeedRecord(ws)) {
      // Preserve any satellite that was edited, deleted, or already synced (`seq > 0`).
      continue;
    }

    const wsNodes = nodesByWs.get(ws.id) ?? [];
    const hasTouchedNode = wsNodes.some(
      (node) => !isUntouchedLocalSeedRecord(node) || !isPresetSatelliteNodeId(ws.id, node.id),
    );
    if (hasTouchedNode) {
      continue;
    }

    const wsEdges = edgesByWs.get(ws.id) ?? [];
    const hasTouchedEdge = wsEdges.some(
      (edge) => !isUntouchedLocalSeedRecord(edge) || !isPresetSatelliteEdgeId(ws.id, edge.id),
    );
    if (hasTouchedEdge) {
      continue;
    }

    const wsLinks = linksByWs.get(ws.id) ?? [];
    const hasTouchedLink = wsLinks.some(
      (link) =>
        !isUntouchedLocalSeedRecord(link) ||
        (!LEGACY_SATELLITE_LINK_ID_RE.test(link.id) && !LEGACY_WEAK_LINK_ID_RE.test(link.id)),
    );
    if (hasTouchedLink) {
      continue;
    }

    const groupTargets: LocalEntityPurgeTarget[] = [{ entity: "workspaces", id: ws.id }];
    for (const node of wsNodes) {
      groupTargets.push({ entity: "nodes", id: node.id });
    }
    for (const edge of wsEdges) {
      groupTargets.push({ entity: "edges", id: edge.id });
    }
    for (const link of wsLinks) {
      groupTargets.push({ entity: "workspace_links", id: link.id });
      satelliteIncidentLinkIds.add(link.id);
    }
    satelliteGroups.push(groupTargets);
  }

  let totalPurged = 0;

  // Purge each satellite group atomically inside its own readwrite transaction precondition check.
  for (const groupTargets of satelliteGroups) {
    totalPurged += await storage.purgeLocalEntities(groupTargets, purgeOptions);
  }

  // Purge standalone untouched pure-local legacy weak links (e.g. hub-to-hub weak-link-*).
  for (const link of allLinks) {
    if (
      satelliteIncidentLinkIds.has(link.id) ||
      !LEGACY_WEAK_LINK_ID_RE.test(link.id) ||
      !isUntouchedLocalSeedRecord(link)
    ) {
      continue;
    }
    totalPurged += await storage.purgeLocalEntities(
      [{ entity: "workspace_links", id: link.id }],
      purgeOptions,
    );
  }

  return totalPurged;
}

export async function loadSpatialStateFromStorage(
  storage: StorageAdapter,
): Promise<HydratedSpatialState> {
  const [
    allWorkspacesWithDeleted,
    rawLinks,
    rawNodes,
    rawEdges,
    rawProfiles,
    localSecretProfileIds,
    pendingOutboxCount,
  ] = await Promise.all([
    storage.listEntities("workspaces", { includeDeleted: true }),
    storage.listEntities("workspace_links"),
    storage.listEntities("nodes"),
    storage.listEntities("edges"),
    storage.listEntities("provider_profiles"),
    storage.listLocalSecretProfileIds(),
    storage.countOutbox(),
  ]);

  if (allWorkspacesWithDeleted.length === 0) {
    return {
      isEmpty: true,
      workspaces: [],
      workspaceLinks: [],
      workspaceContent: {},
      providerProfiles: rawProfiles.map(syncProviderProfileToDomain),
      localSecretProfileIds,
      thinkingByNodeId: {},
      pendingOutboxCount,
    };
  }

  const activeWorkspacesRaw = allWorkspacesWithDeleted.filter((ws) => ws.deleted_at === null);
  const workspaceContent: Record<string, { nodes: CanvasNode[]; edges: CanvasEdge[] }> = {};
  const thinkingByNodeId: Record<string, string> = {};

  for (const ws of activeWorkspacesRaw) {
    workspaceContent[ws.id] = { nodes: [], edges: [] };
  }

  for (const rawNode of rawNodes) {
    const bucket = workspaceContent[rawNode.workspace_id];
    if (!bucket) continue;
    bucket.nodes.push(syncNodeRecordToCanvasNode(rawNode));
    if (rawNode.ai_meta_json) {
      const meta = parseStoredAiNodeMeta(rawNode.ai_meta_json);
      if (meta.thinking && meta.thinking.length > 0) {
        thinkingByNodeId[rawNode.id] = meta.thinking;
      }
    }
  }

  for (const rawEdge of rawEdges) {
    const bucket = workspaceContent[rawEdge.workspace_id];
    if (!bucket) continue;
    bucket.edges.push(syncEdgeRecordToCanvasEdge(rawEdge));
  }

  const nowMs = Date.now();
  const workspaces = activeWorkspacesRaw.map((rawWs) =>
    syncWorkspaceToDomain(rawWs, workspaceContent[rawWs.id]?.nodes.length ?? 0, nowMs),
  );
  const activeWsIds = new Set(workspaces.map((w) => w.id));
  const workspaceLinks = rawLinks
    .filter(
      (link) =>
        activeWsIds.has(link.source_workspace_id) && activeWsIds.has(link.target_workspace_id),
    )
    .map(syncWorkspaceLinkToDomain);

  return {
    isEmpty: false,
    workspaces,
    workspaceLinks,
    workspaceContent,
    providerProfiles: rawProfiles.map(syncProviderProfileToDomain),
    localSecretProfileIds,
    thinkingByNodeId,
    pendingOutboxCount,
  };
}

export interface SeedDemoDatasetResult {
  readonly insertedCount: number;
  readonly skippedExistingCount: number;
}

/**
 * Seeds the Phase 0 demo dataset into a StorageAdapter using atomic insert-if-absent semantics
 * (`onlyIfAbsent: true`, `skipOutbox: true`, fixed historical `DEMO_SEED_TIMESTAMP`) so:
 * 1. Initial demo browsing is reload-durable without polluting `local_outbox`.
 * 2. Real user edits on any device ALWAYS beat unedited demo seeds in LWW.
 * 3. Pre-existing or concurrently pulled cloud rows/tombstones are NEVER overwritten or resurrected.
 */
export async function seedDemoDatasetIntoStorage(
  storage: StorageAdapter,
  dataset: DemoDataset = createDemoDataset(),
): Promise<SeedDemoDatasetResult> {
  const seedOptions = {
    skipOutbox: true,
    now: DEMO_SEED_TIMESTAMP,
    onlyIfAbsent: true,
  } as const;
  let insertedCount = 0;
  let skippedExistingCount = 0;

  const trackWrite = (result: { skipped?: boolean }) => {
    if (result.skipped) {
      skippedExistingCount += 1;
    } else {
      insertedCount += 1;
    }
  };

  for (const ws of dataset.workspaces) {
    trackWrite(await storage.putEntity("workspaces", workspaceToSyncInput(ws), seedOptions));
  }
  for (const link of dataset.workspaceLinks) {
    trackWrite(
      await storage.putEntity("workspace_links", workspaceLinkToSyncInput(link), seedOptions),
    );
  }
  for (const bundle of Object.values(dataset.workspaceContent)) {
    for (const node of bundle.nodes) {
      trackWrite(await storage.putEntity("nodes", canvasNodeToSyncInput(node), seedOptions));
    }
    for (const edge of bundle.edges) {
      trackWrite(await storage.putEntity("edges", canvasEdgeToSyncInput(edge), seedOptions));
    }
  }
  return { insertedCount, skippedExistingCount };
}

/**
 * Resets local canvas entities back to the fresh Phase 0 demo knowledge network while
 * preserving existing provider profiles and local API secrets.
 * Stamps reset demo records with `DEMO_SEED_TIMESTAMP` (never enqueued into `local_outbox`)
 * so real user edits on any device always win LWW over unedited demo seeds.
 */
export async function resetDemoDatasetInStorage(
  storage: StorageAdapter,
  dataset: DemoDataset = createDemoDataset(),
): Promise<DemoDataset> {
  const [meta, existingProfiles, outbox] = await Promise.all([
    storage.getSyncMeta(),
    storage.listEntities("provider_profiles", { includeDeleted: true }),
    storage.listOutbox(),
  ]);

  const workspaces: SyncWorkspaceRecord[] = dataset.workspaces.map((ws) => ({
    ...workspaceToSyncInput(ws),
    created_at: DEMO_SEED_TIMESTAMP,
    updated_at: DEMO_SEED_TIMESTAMP,
    deleted_at: null,
    client_rev: 1,
    client_id: meta.clientId,
    seq: 0,
  }));

  const workspace_links: SyncWorkspaceLinkRecord[] = dataset.workspaceLinks.map((link) => ({
    ...workspaceLinkToSyncInput(link),
    created_at: DEMO_SEED_TIMESTAMP,
    updated_at: DEMO_SEED_TIMESTAMP,
    deleted_at: null,
    client_rev: 1,
    client_id: meta.clientId,
    seq: 0,
  }));

  const nodes: SyncNodeRecord[] = [];
  const edges: SyncEdgeRecord[] = [];
  for (const bundle of Object.values(dataset.workspaceContent)) {
    for (const node of bundle.nodes) {
      nodes.push({
        ...canvasNodeToSyncInput(node),
        created_at: DEMO_SEED_TIMESTAMP,
        updated_at: DEMO_SEED_TIMESTAMP,
        deleted_at: null,
        client_rev: 1,
        client_id: meta.clientId,
        seq: 0,
      });
    }
    for (const edge of bundle.edges) {
      edges.push({
        ...canvasEdgeToSyncInput(edge),
        created_at: DEMO_SEED_TIMESTAMP,
        updated_at: DEMO_SEED_TIMESTAMP,
        deleted_at: null,
        client_rev: 1,
        client_id: meta.clientId,
        seq: 0,
      });
    }
  }

  // Explicitly drain pending offline canvas mutations from local_outbox BEFORE replacing entities
  // so `replaceAllSyncedEntities` never resurrects deleted/abandoned offline workspaces or edits.
  const existingSettings = await storage.listEntities("user_settings", { includeDeleted: true });
  const canvasOutboxAcks = outbox
    .filter((entry) => entry.entity !== "provider_profiles" && entry.entity !== "user_settings")
    .map((entry) => ({
      opId: entry.opId,
      entity: entry.entity,
      id: entry.id,
      updatedAt: entry.updatedAt,
      clientRev: entry.clientRev,
    }));
  if (canvasOutboxAcks.length > 0) {
    await storage.acknowledgeOutboxEntries(canvasOutboxAcks);
  }

  await storage.replaceAllSyncedEntities(
    {
      workspaces,
      workspace_links,
      nodes,
      edges,
      provider_profiles: existingProfiles,
      user_settings: existingSettings,
      chat_messages: [],
    },
    { headSeq: meta.cursor },
  );

  return dataset;
}
