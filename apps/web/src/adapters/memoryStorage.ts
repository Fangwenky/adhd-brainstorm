import {
  SYNC_ENTITY_NAMES,
  type SyncChatMessageRecord,
  type SyncConflict,
  type SyncEntityChanges,
  type SyncEntityName,
  type SyncEntityRecord,
  type SyncEntityRecordMap,
} from "@adhd-brainstorm/shared";
import {
  type ApplyRemoteOptions,
  createInitialSyncMeta,
  type DeleteEntityOptions,
  filterEntityMatchesOptions,
  isLocalOnlyProviderProfile,
  type ListEntitiesOptions,
  type LocalEntityPurgeTarget,
  type LocalSecretRecord,
  makeOutboxKey,
  normalizeSyncEntityRecord,
  type OutboxAck,
  type OutboxEntry,
  type PurgeLocalEntitiesOptions,
  type PutEntityOptions,
  type PutEntityResult,
  prepareLocalEntityWrite,
  type ReplaceAllOptions,
  type StorageAdapter,
  type SyncEntityWriteInput,
  type SyncMetaState,
  satisfiesPurgePrecondition,
  shouldApplyConflictServerRecord,
  shouldApplyRemoteRecord,
  shouldClearOutboxOnRemoteRecord,
  shouldOverlayOutboxOnSnapshot,
  type VaultKeyRecord,
} from "./storage.js";

export interface MemoryStorageOptions {
  clientId?: string;
  now?: () => number;
}

/**
 * Deterministic in-memory StorageAdapter implementation for non-IDB environments and tests.
 * Implements the exact same outbox coalescing, LWW, tombstone non-resurrection, and
 * provider_profiles cloud-safety invariants as IndexedDBStorage.
 */
export class MemoryStorage implements StorageAdapter {
  readonly #entities: { [E in SyncEntityName]: Map<string, SyncEntityRecordMap[E]> };
  readonly #localSecrets = new Map<string, LocalSecretRecord>();
  readonly #vaultKeys = new Map<string, VaultKeyRecord>();
  readonly #outbox = new Map<string, OutboxEntry>();
  readonly #now: () => number;
  #syncMeta: SyncMetaState;

  constructor(options: MemoryStorageOptions = {}) {
    this.#now = options.now ?? (() => Date.now());
    this.#syncMeta = createInitialSyncMeta(options.clientId);
    this.#entities = {
      workspaces: new Map(),
      workspace_links: new Map(),
      nodes: new Map(),
      edges: new Map(),
      provider_profiles: new Map(),
      user_settings: new Map(),
      chat_messages: new Map(),
    };
  }

  async getEntity<E extends SyncEntityName>(
    entity: E,
    id: string,
  ): Promise<SyncEntityRecordMap[E] | null> {
    const found = this.#entities[entity].get(id);
    return found ? normalizeSyncEntityRecord(entity, found) : null;
  }

  async listEntities<E extends SyncEntityName>(
    entity: E,
    options?: ListEntitiesOptions,
  ): Promise<SyncEntityRecordMap[E][]> {
    const out: SyncEntityRecordMap[E][] = [];
    for (const record of this.#entities[entity].values()) {
      if (filterEntityMatchesOptions(entity, record, options)) {
        out.push(normalizeSyncEntityRecord(entity, record));
      }
    }
    out.sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return out;
  }

  async putEntity<E extends SyncEntityName>(
    entity: E,
    input: SyncEntityWriteInput<E>,
    options: PutEntityOptions = {},
  ): Promise<PutEntityResult<E>> {
    const key = makeOutboxKey(entity, input.id);
    const existing = this.#entities[entity].get(input.id);
    const existingOutbox = this.#outbox.get(key) as OutboxEntry<E> | undefined;

    if (options.onlyIfAbsent === true) {
      const existingRecord = existing ?? existingOutbox?.record;
      if (existingRecord !== undefined) {
        return {
          record: normalizeSyncEntityRecord(entity, existingRecord),
          outboxEntry: null,
          skipped: true,
        };
      }
    }

    const hasExplicitNow = options.now !== undefined;
    const now = options.now ?? this.#now();

    const prepared = prepareLocalEntityWrite(
      entity,
      input,
      existing,
      existingOutbox,
      this.#syncMeta.clientId,
      now,
      options.skipOutbox === true,
      hasExplicitNow,
    );

    this.#entities[entity].set(prepared.record.id, { ...prepared.record });
    if (prepared.outboxEntry) {
      this.#outbox.set(key, {
        ...prepared.outboxEntry,
        record: { ...prepared.outboxEntry.record },
      });
    } else if (prepared.removeExistingOutbox) {
      this.#outbox.delete(key);
    }

    return {
      record: { ...prepared.record },
      outboxEntry: prepared.outboxEntry
        ? { ...prepared.outboxEntry, record: { ...prepared.outboxEntry.record } }
        : null,
      skipped: false,
    };
  }

  async deleteEntity<E extends SyncEntityName>(
    entity: E,
    id: string,
    options: DeleteEntityOptions = {},
  ): Promise<PutEntityResult<E> | null> {
    const existing = this.#entities[entity].get(id);
    if (!existing) {
      return null;
    }
    const now = options.now ?? this.#now();
    const deleteStamp = Math.max(now, existing.updated_at + 1);
    return this.putEntity(
      entity,
      {
        ...existing,
        deleted_at: existing.deleted_at ?? deleteStamp,
      } as SyncEntityWriteInput<E>,
      {
        skipOutbox: options.skipOutbox,
        now: deleteStamp,
      },
    );
  }

  async listChatMessages(
    workspaceId: string,
    options?: { includeDeleted?: boolean },
  ): Promise<SyncChatMessageRecord[]> {
    return this.listEntities("chat_messages", {
      workspaceId,
      includeDeleted: options?.includeDeleted,
    });
  }

  async saveChatMessage(
    input: SyncEntityWriteInput<"chat_messages">,
    options?: PutEntityOptions,
  ): Promise<PutEntityResult<"chat_messages">> {
    return this.putEntity("chat_messages", input, options);
  }

  async deleteChatMessage(
    id: string,
    options?: DeleteEntityOptions,
  ): Promise<PutEntityResult<"chat_messages"> | null> {
    return this.deleteEntity("chat_messages", id, options);
  }

  async purgeLocalEntities(
    targets: readonly LocalEntityPurgeTarget[],
    options?: PurgeLocalEntitiesOptions,
  ): Promise<number> {
    if (targets.length === 0) {
      return 0;
    }

    const verifiedExistingTargets: LocalEntityPurgeTarget[] = [];
    const seen = new Set<string>();

    // Phase 1: Atomically verify EVERY target against both entity map and local_outbox.
    for (const target of targets) {
      const key = makeOutboxKey(target.entity, target.id);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const table = this.#entities[target.entity] as Map<string, SyncEntityRecord>;
      const existing = table.get(target.id);
      const existingOutbox = this.#outbox.get(key);
      if (!satisfiesPurgePrecondition(existing, existingOutbox, options)) {
        return 0;
      }
      if (existing !== undefined) {
        verifiedExistingTargets.push(target);
      }
    }

    // Phase 2: Delete ONLY verified untouched entity rows; NEVER delete from local_outbox.
    let purged = 0;
    for (const target of verifiedExistingTargets) {
      const table = this.#entities[target.entity] as Map<string, SyncEntityRecord>;
      if (table.delete(target.id)) {
        purged += 1;
      }
    }
    return purged;
  }

  async getLocalSecret(profileId: string): Promise<string | null> {
    return this.#localSecrets.get(profileId)?.secret ?? null;
  }

  async setLocalSecret(profileId: string, secret: string, now?: number): Promise<void> {
    this.#localSecrets.set(profileId, {
      profileId,
      secret,
      updatedAt: now ?? this.#now(),
    });
  }

  async deleteLocalSecret(profileId: string): Promise<void> {
    this.#localSecrets.delete(profileId);
  }

  async listLocalSecretProfileIds(): Promise<string[]> {
    return Array.from(this.#localSecrets.keys()).sort();
  }

  async getVaultKey(id: string): Promise<VaultKeyRecord | null> {
    return this.#vaultKeys.get(id) ?? null;
  }

  async putVaultKey(record: VaultKeyRecord): Promise<void> {
    this.#vaultKeys.set(record.id, { ...record });
  }

  async deleteVaultKey(id: string): Promise<void> {
    this.#vaultKeys.delete(id);
  }

  async clearVaultKeys(): Promise<void> {
    this.#vaultKeys.clear();
  }

  async getSyncMeta(): Promise<SyncMetaState> {
    return { ...this.#syncMeta };
  }

  async updateSyncMeta(patch: Partial<SyncMetaState>): Promise<SyncMetaState> {
    this.#syncMeta = {
      ...this.#syncMeta,
      ...patch,
    };
    return { ...this.#syncMeta };
  }

  async listOutbox(limit?: number): Promise<OutboxEntry[]> {
    const entries = Array.from(this.#outbox.values()).sort(
      (a, b) => a.enqueuedAt - b.enqueuedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );
    const sliced = limit !== undefined ? entries.slice(0, Math.max(0, limit)) : entries;
    return sliced.map((entry) => ({
      ...entry,
      record: normalizeSyncEntityRecord(
        entry.entity,
        entry.record as SyncEntityRecordMap[typeof entry.entity],
      ),
    }));
  }

  async countOutbox(): Promise<number> {
    return this.#outbox.size;
  }

  async acknowledgeOutboxEntries(acks: readonly OutboxAck[]): Promise<number> {
    let removed = 0;
    for (const ack of acks) {
      const key = makeOutboxKey(ack.entity, ack.id);
      const current = this.#outbox.get(key);
      if (
        current &&
        current.opId === ack.opId &&
        current.updatedAt === ack.updatedAt &&
        current.clientRev === ack.clientRev
      ) {
        this.#outbox.delete(key);
        removed += 1;

        if (ack.seq !== undefined) {
          const table = this.#entities[ack.entity] as Map<string, SyncEntityRecord>;
          const existing = table.get(ack.id);
          if (
            existing &&
            existing.updated_at === ack.updatedAt &&
            existing.client_rev === ack.clientRev &&
            existing.client_id === this.#syncMeta.clientId
          ) {
            table.set(ack.id, { ...existing, seq: ack.seq });
          }
        }
      }
    }
    return removed;
  }

  async applyConflictRecord(
    conflict: SyncConflict,
    sentEntry?: Pick<OutboxEntry, "opId" | "entity" | "id" | "updatedAt" | "clientRev">,
  ): Promise<void> {
    const entity = conflict.entity;
    const serverRecord = normalizeSyncEntityRecord(
      entity,
      conflict.serverRecord as SyncEntityRecordMap[typeof entity],
    );
    const key = makeOutboxKey(entity, serverRecord.id);
    const currentOutbox = this.#outbox.get(key);
    const table = this.#entities[entity] as Map<string, SyncEntityRecord>;
    const existing = table.get(serverRecord.id);

    const hasNewerInFlightLocalWrite =
      sentEntry !== undefined &&
      currentOutbox !== undefined &&
      currentOutbox.opId !== sentEntry.opId;

    // If a newer local mutation was written while push was in flight, only overwrite if the server
    // record is a tombstone (non-resurrection) or strictly beats the newer local mutation.
    if (
      shouldApplyConflictServerRecord(
        existing,
        serverRecord,
        currentOutbox,
        conflict.opId,
        hasNewerInFlightLocalWrite,
      )
    ) {
      table.set(serverRecord.id, serverRecord);
    }

    if (hasNewerInFlightLocalWrite) {
      if (shouldClearOutboxOnRemoteRecord(currentOutbox, serverRecord, this.#syncMeta.clientId)) {
        this.#outbox.delete(key);
      }
      return;
    }

    if (
      currentOutbox &&
      (currentOutbox.opId === conflict.opId ||
        shouldClearOutboxOnRemoteRecord(currentOutbox, serverRecord, this.#syncMeta.clientId))
    ) {
      this.#outbox.delete(key);
    }
  }

  async applyRemoteChanges(
    changes: Partial<SyncEntityChanges>,
    options: ApplyRemoteOptions = {},
  ): Promise<number> {
    let appliedCount = 0;
    for (const entity of SYNC_ENTITY_NAMES) {
      const records = changes[entity] as SyncEntityRecord[] | undefined;
      if (!records || records.length === 0) {
        continue;
      }
      const table = this.#entities[entity] as Map<string, SyncEntityRecord>;
      for (const incoming of records) {
        const existing = table.get(incoming.id);
        if (shouldApplyRemoteRecord(existing, incoming)) {
          const isStateChange =
            !existing ||
            existing.updated_at !== incoming.updated_at ||
            existing.client_rev !== incoming.client_rev ||
            existing.client_id !== incoming.client_id ||
            existing.deleted_at !== incoming.deleted_at;
          table.set(
            incoming.id,
            normalizeSyncEntityRecord(entity, incoming as SyncEntityRecordMap[typeof entity]),
          );
          if (isStateChange) {
            appliedCount += 1;
          }
        }
        const outboxKey = makeOutboxKey(entity, incoming.id);
        const currentOutbox = this.#outbox.get(outboxKey);
        if (shouldClearOutboxOnRemoteRecord(currentOutbox, incoming, this.#syncMeta.clientId)) {
          this.#outbox.delete(outboxKey);
        }
      }
    }

    if (options.nextCursor !== undefined) {
      this.#syncMeta.cursor = options.nextCursor;
    }
    if (options.syncedAt !== undefined) {
      this.#syncMeta.lastPullAt = options.syncedAt;
      this.#syncMeta.lastSyncAt = options.syncedAt;
    }
    return appliedCount;
  }

  async replaceAllSyncedEntities(
    changes: SyncEntityChanges,
    options: ReplaceAllOptions,
  ): Promise<void> {
    // Preserve local_only / local_cli provider profiles before clearing synced tables.
    const preservedLocalProfiles = Array.from(this.#entities.provider_profiles.values())
      .filter(isLocalOnlyProviderProfile)
      .map((profile) => ({ ...profile }));

    const snapshotByEntity = new Map<SyncEntityName, Map<string, SyncEntityRecord>>();
    for (const entity of SYNC_ENTITY_NAMES) {
      const records = changes[entity] as SyncEntityRecord[] | undefined;
      if (records === undefined) {
        continue;
      }
      const table = this.#entities[entity] as Map<string, SyncEntityRecord>;
      table.clear();
      const snapshotMap = new Map<string, SyncEntityRecord>();
      snapshotByEntity.set(entity, snapshotMap);
      for (const record of records) {
        const cloned = normalizeSyncEntityRecord(
          entity,
          record as SyncEntityRecordMap[typeof entity],
        );
        table.set(cloned.id, cloned);
        snapshotMap.set(cloned.id, cloned);
      }
    }

    const profileSnapshotMap = snapshotByEntity.get("provider_profiles");
    for (const localProfile of preservedLocalProfiles) {
      this.#entities.provider_profiles.set(localProfile.id, localProfile);
      profileSnapshotMap?.set(localProfile.id, localProfile);
    }

    // Overlay pending local_outbox entries that beat (or are absent from) the snapshot,
    // and prune losing outbox entries so stale ops are never uselessly re-pushed.
    for (const [key, entry] of Array.from(this.#outbox.entries())) {
      const table = this.#entities[entry.entity] as Map<string, SyncEntityRecord>;
      const snapshotRow = snapshotByEntity.get(entry.entity)?.get(entry.id);
      if (shouldOverlayOutboxOnSnapshot(entry, snapshotRow, this.#syncMeta.clientId)) {
        table.set(
          entry.id,
          normalizeSyncEntityRecord(
            entry.entity,
            entry.record as SyncEntityRecordMap[typeof entry.entity],
          ),
        );
      } else {
        this.#outbox.delete(key);
      }
    }

    // Preserve `local_secrets` and winning `local_outbox` entries across snapshot rebuilds.
    this.#syncMeta.cursor = options.headSeq;
    const syncedAt = options.syncedAt ?? this.#now();
    this.#syncMeta.lastPullAt = syncedAt;
    this.#syncMeta.lastSyncAt = syncedAt;
  }

  async clearAllLocalData(): Promise<void> {
    for (const entity of SYNC_ENTITY_NAMES) {
      this.#entities[entity].clear();
    }
    this.#localSecrets.clear();
    this.#vaultKeys.clear();
    this.#outbox.clear();
    this.#syncMeta = createInitialSyncMeta(this.#syncMeta.clientId);
  }

  async close(): Promise<void> {
    // No external handles to close in memory mode.
  }
}
