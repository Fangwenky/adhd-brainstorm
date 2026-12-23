import {
  SYNC_ENTITY_NAMES,
  type SyncChatMessageRecord,
  type SyncConflict,
  type SyncEntityChanges,
  type SyncEntityName,
  type SyncEntityRecord,
  type SyncEntityRecordMap,
  type SyncProviderProfileRecord,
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

export const DEFAULT_IDB_NAME = "adhd-brainstorm-local";
export const DEFAULT_IDB_VERSION = 3;

const STORE_LOCAL_SECRETS = "local_secrets";
const STORE_VAULT_KEYS = "vault_keys";
const STORE_SYNC_META = "sync_meta";
const STORE_LOCAL_OUTBOX = "local_outbox";
const SYNC_META_KEY = "singleton";

interface StoredSyncMetaRow {
  key: string;
  value: SyncMetaState;
}

export interface IndexedDBStorageOptions {
  dbName?: string;
  clientId?: string;
  now?: () => number;
  indexedDB?: IDBFactory;
}

function idbRequestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
  });
}

function idbTransactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed."));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted."));
  });
}

/**
 * Browser-native IndexedDB StorageAdapter implementation with transactional reads/writes,
 * schema migration in `onupgradeneeded`, local-only secrets store, and coalesced outbox.
 */
export class IndexedDBStorage implements StorageAdapter {
  readonly #dbName: string;
  readonly #clientIdHint?: string;
  readonly #now: () => number;
  readonly #idbFactory: IDBFactory | undefined;
  #dbPromise: Promise<IDBDatabase> | null = null;

  constructor(options: IndexedDBStorageOptions = {}) {
    this.#dbName = options.dbName ?? DEFAULT_IDB_NAME;
    this.#clientIdHint = options.clientId;
    this.#now = options.now ?? (() => Date.now());
    this.#idbFactory = options.indexedDB ?? globalThis.indexedDB;
  }

  #openDb(): Promise<IDBDatabase> {
    if (this.#dbPromise) {
      return this.#dbPromise;
    }
    const factory = this.#idbFactory;
    if (!factory) {
      return Promise.reject(new Error("IndexedDB is not available in this environment."));
    }

    const openPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(this.#dbName, DEFAULT_IDB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const entity of SYNC_ENTITY_NAMES) {
          if (!db.objectStoreNames.contains(entity)) {
            const store = db.createObjectStore(entity, { keyPath: "id" });
            if (entity === "nodes" || entity === "edges" || entity === "chat_messages") {
              store.createIndex("by_workspace", "workspace_id", { unique: false });
            }
          }
        }
        if (!db.objectStoreNames.contains(STORE_LOCAL_SECRETS)) {
          db.createObjectStore(STORE_LOCAL_SECRETS, { keyPath: "profileId" });
        }
        if (!db.objectStoreNames.contains(STORE_VAULT_KEYS)) {
          db.createObjectStore(STORE_VAULT_KEYS, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_SYNC_META)) {
          db.createObjectStore(STORE_SYNC_META, { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains(STORE_LOCAL_OUTBOX)) {
          const outboxStore = db.createObjectStore(STORE_LOCAL_OUTBOX, { keyPath: "key" });
          outboxStore.createIndex("by_enqueued_at", "enqueuedAt", { unique: false });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          if (this.#dbPromise === openPromise) {
            this.#dbPromise = null;
          }
        };
        db.onclose = () => {
          if (this.#dbPromise === openPromise) {
            this.#dbPromise = null;
          }
        };
        resolve(db);
      };
      request.onerror = () => {
        if (this.#dbPromise === openPromise) {
          this.#dbPromise = null;
        }
        reject(request.error ?? new Error("Failed to open IndexedDB database."));
      };
    });

    this.#dbPromise = openPromise;
    return openPromise;
  }

  async #readOrInitSyncMetaInTx(metaStore: IDBObjectStore): Promise<SyncMetaState> {
    const existing = (await idbRequestToPromise(
      metaStore.get(SYNC_META_KEY) as IDBRequest<StoredSyncMetaRow | undefined>,
    )) as StoredSyncMetaRow | undefined;
    if (existing?.value) {
      return { ...existing.value };
    }
    const initial = createInitialSyncMeta(this.#clientIdHint);
    metaStore.put({ key: SYNC_META_KEY, value: initial } satisfies StoredSyncMetaRow);
    return { ...initial };
  }

  async getEntity<E extends SyncEntityName>(
    entity: E,
    id: string,
  ): Promise<SyncEntityRecordMap[E] | null> {
    const db = await this.#openDb();
    const tx = db.transaction([entity], "readonly");
    const store = tx.objectStore(entity);
    const result = (await idbRequestToPromise(
      store.get(id) as IDBRequest<SyncEntityRecordMap[E] | undefined>,
    )) as SyncEntityRecordMap[E] | undefined;
    await idbTransactionDone(tx);
    return result ? normalizeSyncEntityRecord(entity, result) : null;
  }

  async listEntities<E extends SyncEntityName>(
    entity: E,
    options?: ListEntitiesOptions,
  ): Promise<SyncEntityRecordMap[E][]> {
    const db = await this.#openDb();
    const tx = db.transaction([entity], "readonly");
    const store = tx.objectStore(entity);
    let rows: SyncEntityRecordMap[E][];

    if (
      options?.workspaceId !== undefined &&
      (entity === "nodes" || entity === "edges" || entity === "chat_messages") &&
      store.indexNames.contains("by_workspace")
    ) {
      const idx = store.index("by_workspace");
      rows = (await idbRequestToPromise(
        idx.getAll(options.workspaceId) as IDBRequest<SyncEntityRecordMap[E][]>,
      )) as SyncEntityRecordMap[E][];
    } else {
      rows = (await idbRequestToPromise(
        store.getAll() as IDBRequest<SyncEntityRecordMap[E][]>,
      )) as SyncEntityRecordMap[E][];
    }

    await idbTransactionDone(tx);
    const filtered = rows
      .filter((row) => filterEntityMatchesOptions(entity, row, options))
      .map((row) => normalizeSyncEntityRecord(entity, row));
    filtered.sort(
      (a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    return filtered;
  }

  async putEntity<E extends SyncEntityName>(
    entity: E,
    input: SyncEntityWriteInput<E>,
    options: PutEntityOptions = {},
  ): Promise<PutEntityResult<E>> {
    const db = await this.#openDb();
    const tx = db.transaction([entity, STORE_LOCAL_OUTBOX, STORE_SYNC_META], "readwrite");
    const entityStore = tx.objectStore(entity);
    const outboxStore = tx.objectStore(STORE_LOCAL_OUTBOX);
    const metaStore = tx.objectStore(STORE_SYNC_META);

    const key = makeOutboxKey(entity, input.id);
    const [meta, existing, existingOutbox] = await Promise.all([
      this.#readOrInitSyncMetaInTx(metaStore),
      idbRequestToPromise(
        entityStore.get(input.id) as IDBRequest<SyncEntityRecordMap[E] | undefined>,
      ),
      idbRequestToPromise(outboxStore.get(key) as IDBRequest<OutboxEntry<E> | undefined>),
    ]);

    if (options.onlyIfAbsent === true) {
      const existingRecord = existing ?? existingOutbox?.record;
      if (existingRecord !== undefined) {
        await idbTransactionDone(tx);
        return {
          record: normalizeSyncEntityRecord(entity, existingRecord),
          outboxEntry: null,
          skipped: true,
        };
      }
    }

    let prepared: ReturnType<typeof prepareLocalEntityWrite<E>>;
    try {
      prepared = prepareLocalEntityWrite(
        entity,
        input,
        existing,
        existingOutbox,
        meta.clientId,
        options.now ?? this.#now(),
        options.skipOutbox === true,
        options.now !== undefined,
      );
    } catch (err) {
      tx.abort();
      throw err;
    }

    entityStore.put(prepared.record);
    if (prepared.outboxEntry) {
      outboxStore.put(prepared.outboxEntry);
    } else if (prepared.removeExistingOutbox) {
      outboxStore.delete(key);
    }

    await idbTransactionDone(tx);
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
    const db = await this.#openDb();
    const tx = db.transaction([entity, STORE_LOCAL_OUTBOX, STORE_SYNC_META], "readwrite");
    const entityStore = tx.objectStore(entity);
    const outboxStore = tx.objectStore(STORE_LOCAL_OUTBOX);
    const metaStore = tx.objectStore(STORE_SYNC_META);

    const key = makeOutboxKey(entity, id);
    const [meta, existing, existingOutbox] = await Promise.all([
      this.#readOrInitSyncMetaInTx(metaStore),
      idbRequestToPromise(entityStore.get(id) as IDBRequest<SyncEntityRecordMap[E] | undefined>),
      idbRequestToPromise(outboxStore.get(key) as IDBRequest<OutboxEntry<E> | undefined>),
    ]);

    if (!existing) {
      await idbTransactionDone(tx);
      return null;
    }

    const now = options.now ?? this.#now();
    const deleteStamp = Math.max(now, existing.updated_at + 1);

    let prepared: ReturnType<typeof prepareLocalEntityWrite<E>>;
    try {
      prepared = prepareLocalEntityWrite(
        entity,
        {
          ...existing,
          deleted_at: existing.deleted_at ?? deleteStamp,
        } as SyncEntityWriteInput<E>,
        existing,
        existingOutbox,
        meta.clientId,
        deleteStamp,
        options.skipOutbox === true,
      );
    } catch (err) {
      tx.abort();
      throw err;
    }

    entityStore.put(prepared.record);
    if (prepared.outboxEntry) {
      outboxStore.put(prepared.outboxEntry);
    } else if (prepared.removeExistingOutbox) {
      outboxStore.delete(key);
    }

    await idbTransactionDone(tx);
    return {
      record: { ...prepared.record },
      outboxEntry: prepared.outboxEntry
        ? { ...prepared.outboxEntry, record: { ...prepared.outboxEntry.record } }
        : null,
    };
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

    const uniqueTargets: LocalEntityPurgeTarget[] = [];
    const seen = new Set<string>();
    for (const target of targets) {
      const key = makeOutboxKey(target.entity, target.id);
      if (!seen.has(key)) {
        seen.add(key);
        uniqueTargets.push(target);
      }
    }

    const db = await this.#openDb();
    const involvedStores = new Set<string>([STORE_LOCAL_OUTBOX]);
    for (const target of uniqueTargets) {
      involvedStores.add(target.entity);
    }
    const tx = db.transaction(Array.from(involvedStores), "readwrite");
    const outboxStore = tx.objectStore(STORE_LOCAL_OUTBOX);

    // Phase 1: Re-verify EVERY target record against both entity store and local_outbox
    // inside this single readwrite transaction before deleting anything.
    const checks = await Promise.all(
      uniqueTargets.map(async (target) => {
        const entityStore = tx.objectStore(target.entity);
        const key = makeOutboxKey(target.entity, target.id);
        const [existing, existingOutbox] = await Promise.all([
          idbRequestToPromise(
            entityStore.get(target.id) as IDBRequest<SyncEntityRecord | undefined>,
          ),
          idbRequestToPromise(outboxStore.get(key) as IDBRequest<OutboxEntry | undefined>),
        ]);
        return { target, existing, existingOutbox };
      }),
    );

    const verifiedExistingTargets: LocalEntityPurgeTarget[] = [];
    for (const { target, existing, existingOutbox } of checks) {
      if (!satisfiesPurgePrecondition(existing, existingOutbox, options)) {
        await idbTransactionDone(tx);
        return 0;
      }
      if (existing !== undefined) {
        verifiedExistingTargets.push(target);
      }
    }

    // Phase 2: Delete ONLY verified untouched entity rows; NEVER delete from local_outbox.
    let purged = 0;
    for (const target of verifiedExistingTargets) {
      const entityStore = tx.objectStore(target.entity);
      entityStore.delete(target.id);
      purged += 1;
    }
    await idbTransactionDone(tx);
    return purged;
  }

  async getLocalSecret(profileId: string): Promise<string | null> {
    const db = await this.#openDb();
    const tx = db.transaction([STORE_LOCAL_SECRETS], "readonly");
    const result = (await idbRequestToPromise(
      tx.objectStore(STORE_LOCAL_SECRETS).get(profileId) as IDBRequest<
        LocalSecretRecord | undefined
      >,
    )) as LocalSecretRecord | undefined;
    await idbTransactionDone(tx);
    return result?.secret ?? null;
  }

  async setLocalSecret(profileId: string, secret: string, now?: number): Promise<void> {
    const db = await this.#openDb();
    const tx = db.transaction([STORE_LOCAL_SECRETS], "readwrite");
    const row: LocalSecretRecord = {
      profileId,
      secret,
      updatedAt: now ?? this.#now(),
    };
    tx.objectStore(STORE_LOCAL_SECRETS).put(row);
    await idbTransactionDone(tx);
  }

  async deleteLocalSecret(profileId: string): Promise<void> {
    const db = await this.#openDb();
    const tx = db.transaction([STORE_LOCAL_SECRETS], "readwrite");
    tx.objectStore(STORE_LOCAL_SECRETS).delete(profileId);
    await idbTransactionDone(tx);
  }

  async listLocalSecretProfileIds(): Promise<string[]> {
    const db = await this.#openDb();
    const tx = db.transaction([STORE_LOCAL_SECRETS], "readonly");
    const rows = (await idbRequestToPromise(
      tx.objectStore(STORE_LOCAL_SECRETS).getAll() as IDBRequest<LocalSecretRecord[]>,
    )) as LocalSecretRecord[];
    await idbTransactionDone(tx);
    return rows.map((r) => r.profileId).sort();
  }

  async getVaultKey(id: string): Promise<VaultKeyRecord | null> {
    const db = await this.#openDb();
    const tx = db.transaction([STORE_VAULT_KEYS], "readonly");
    const result = (await idbRequestToPromise(
      tx.objectStore(STORE_VAULT_KEYS).get(id) as IDBRequest<VaultKeyRecord | undefined>,
    )) as VaultKeyRecord | undefined;
    await idbTransactionDone(tx);
    return result ?? null;
  }

  async putVaultKey(record: VaultKeyRecord): Promise<void> {
    const db = await this.#openDb();
    const tx = db.transaction([STORE_VAULT_KEYS], "readwrite");
    tx.objectStore(STORE_VAULT_KEYS).put(record);
    await idbTransactionDone(tx);
  }

  async deleteVaultKey(id: string): Promise<void> {
    const db = await this.#openDb();
    const tx = db.transaction([STORE_VAULT_KEYS], "readwrite");
    tx.objectStore(STORE_VAULT_KEYS).delete(id);
    await idbTransactionDone(tx);
  }

  async clearVaultKeys(): Promise<void> {
    const db = await this.#openDb();
    const tx = db.transaction([STORE_VAULT_KEYS], "readwrite");
    tx.objectStore(STORE_VAULT_KEYS).clear();
    await idbTransactionDone(tx);
  }

  async getSyncMeta(): Promise<SyncMetaState> {
    const db = await this.#openDb();
    const tx = db.transaction([STORE_SYNC_META], "readwrite");
    const meta = await this.#readOrInitSyncMetaInTx(tx.objectStore(STORE_SYNC_META));
    await idbTransactionDone(tx);
    return meta;
  }

  async updateSyncMeta(patch: Partial<SyncMetaState>): Promise<SyncMetaState> {
    const db = await this.#openDb();
    const tx = db.transaction([STORE_SYNC_META], "readwrite");
    const store = tx.objectStore(STORE_SYNC_META);
    const current = await this.#readOrInitSyncMetaInTx(store);
    const next: SyncMetaState = { ...current, ...patch };
    store.put({ key: SYNC_META_KEY, value: next } satisfies StoredSyncMetaRow);
    await idbTransactionDone(tx);
    return { ...next };
  }

  async listOutbox(limit?: number): Promise<OutboxEntry[]> {
    const db = await this.#openDb();
    const tx = db.transaction([STORE_LOCAL_OUTBOX], "readonly");
    const rows = (await idbRequestToPromise(
      tx.objectStore(STORE_LOCAL_OUTBOX).getAll() as IDBRequest<OutboxEntry[]>,
    )) as OutboxEntry[];
    await idbTransactionDone(tx);
    rows.sort(
      (a, b) => a.enqueuedAt - b.enqueuedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );
    const sliced = limit !== undefined ? rows.slice(0, Math.max(0, limit)) : rows;
    return sliced.map((entry) => ({
      ...entry,
      record: normalizeSyncEntityRecord(
        entry.entity,
        entry.record as SyncEntityRecordMap[typeof entry.entity],
      ),
    }));
  }

  async countOutbox(): Promise<number> {
    const db = await this.#openDb();
    const tx = db.transaction([STORE_LOCAL_OUTBOX], "readonly");
    const count = await idbRequestToPromise(tx.objectStore(STORE_LOCAL_OUTBOX).count());
    await idbTransactionDone(tx);
    return count;
  }

  async acknowledgeOutboxEntries(acks: readonly OutboxAck[]): Promise<number> {
    if (acks.length === 0) {
      return 0;
    }
    const db = await this.#openDb();
    const involvedStores = new Set<string>([STORE_LOCAL_OUTBOX, STORE_SYNC_META]);
    for (const ack of acks) {
      involvedStores.add(ack.entity);
    }
    const tx = db.transaction(Array.from(involvedStores), "readwrite");
    const outboxStore = tx.objectStore(STORE_LOCAL_OUTBOX);
    const meta = await this.#readOrInitSyncMetaInTx(tx.objectStore(STORE_SYNC_META));

    let removed = 0;
    for (const ack of acks) {
      const key = makeOutboxKey(ack.entity, ack.id);
      const current = (await idbRequestToPromise(
        outboxStore.get(key) as IDBRequest<OutboxEntry | undefined>,
      )) as OutboxEntry | undefined;

      if (
        current &&
        current.opId === ack.opId &&
        current.updatedAt === ack.updatedAt &&
        current.clientRev === ack.clientRev
      ) {
        outboxStore.delete(key);
        removed += 1;

        if (ack.seq !== undefined) {
          const entityStore = tx.objectStore(ack.entity);
          const existing = (await idbRequestToPromise(
            entityStore.get(ack.id) as IDBRequest<SyncEntityRecord | undefined>,
          )) as SyncEntityRecord | undefined;
          if (
            existing &&
            existing.updated_at === ack.updatedAt &&
            existing.client_rev === ack.clientRev &&
            existing.client_id === meta.clientId
          ) {
            entityStore.put({ ...existing, seq: ack.seq });
          }
        }
      }
    }

    await idbTransactionDone(tx);
    return removed;
  }

  async applyConflictRecord(
    conflict: SyncConflict,
    sentEntry?: Pick<OutboxEntry, "opId" | "entity" | "id" | "updatedAt" | "clientRev">,
  ): Promise<void> {
    const db = await this.#openDb();
    const entity = conflict.entity;
    const serverRecord = normalizeSyncEntityRecord(
      entity,
      conflict.serverRecord as SyncEntityRecordMap[typeof entity],
    );
    const tx = db.transaction([entity, STORE_LOCAL_OUTBOX, STORE_SYNC_META], "readwrite");
    const entityStore = tx.objectStore(entity);
    const outboxStore = tx.objectStore(STORE_LOCAL_OUTBOX);
    const key = makeOutboxKey(entity, serverRecord.id);

    const [meta, existing, currentOutbox] = await Promise.all([
      this.#readOrInitSyncMetaInTx(tx.objectStore(STORE_SYNC_META)),
      idbRequestToPromise(
        entityStore.get(serverRecord.id) as IDBRequest<SyncEntityRecord | undefined>,
      ),
      idbRequestToPromise(outboxStore.get(key) as IDBRequest<OutboxEntry | undefined>),
    ]);

    const hasNewerInFlightLocalWrite =
      sentEntry !== undefined &&
      currentOutbox !== undefined &&
      currentOutbox.opId !== sentEntry.opId;

    if (
      shouldApplyConflictServerRecord(
        existing,
        serverRecord,
        currentOutbox,
        conflict.opId,
        hasNewerInFlightLocalWrite,
      )
    ) {
      entityStore.put(serverRecord);
    }

    if (hasNewerInFlightLocalWrite) {
      if (shouldClearOutboxOnRemoteRecord(currentOutbox, serverRecord, meta.clientId)) {
        outboxStore.delete(key);
      }
    } else if (
      currentOutbox &&
      (currentOutbox.opId === conflict.opId ||
        shouldClearOutboxOnRemoteRecord(currentOutbox, serverRecord, meta.clientId))
    ) {
      outboxStore.delete(key);
    }

    await idbTransactionDone(tx);
  }

  async applyRemoteChanges(
    changes: Partial<SyncEntityChanges>,
    options: ApplyRemoteOptions = {},
  ): Promise<number> {
    const db = await this.#openDb();
    const stores = [...SYNC_ENTITY_NAMES, STORE_LOCAL_OUTBOX, STORE_SYNC_META];
    const tx = db.transaction(stores, "readwrite");
    const outboxStore = tx.objectStore(STORE_LOCAL_OUTBOX);
    const metaStore = tx.objectStore(STORE_SYNC_META);
    const meta = await this.#readOrInitSyncMetaInTx(metaStore);
    let appliedCount = 0;

    for (const entity of SYNC_ENTITY_NAMES) {
      const records = changes[entity] as SyncEntityRecord[] | undefined;
      if (!records || records.length === 0) {
        continue;
      }
      const entityStore = tx.objectStore(entity);
      for (const incoming of records) {
        const key = makeOutboxKey(entity, incoming.id);
        const [existing, currentOutbox] = await Promise.all([
          idbRequestToPromise(
            entityStore.get(incoming.id) as IDBRequest<SyncEntityRecord | undefined>,
          ),
          idbRequestToPromise(outboxStore.get(key) as IDBRequest<OutboxEntry | undefined>),
        ]);

        if (shouldApplyRemoteRecord(existing, incoming)) {
          const isStateChange =
            !existing ||
            existing.updated_at !== incoming.updated_at ||
            existing.client_rev !== incoming.client_rev ||
            existing.client_id !== incoming.client_id ||
            existing.deleted_at !== incoming.deleted_at;
          entityStore.put(
            normalizeSyncEntityRecord(entity, incoming as SyncEntityRecordMap[typeof entity]),
          );
          if (isStateChange) {
            appliedCount += 1;
          }
        }
        if (shouldClearOutboxOnRemoteRecord(currentOutbox, incoming, meta.clientId)) {
          outboxStore.delete(key);
        }
      }
    }

    const nextMeta: SyncMetaState = {
      ...meta,
      ...(options.nextCursor !== undefined ? { cursor: options.nextCursor } : {}),
      ...(options.syncedAt !== undefined
        ? { lastPullAt: options.syncedAt, lastSyncAt: options.syncedAt }
        : {}),
    };
    metaStore.put({ key: SYNC_META_KEY, value: nextMeta } satisfies StoredSyncMetaRow);

    await idbTransactionDone(tx);
    return appliedCount;
  }

  async replaceAllSyncedEntities(
    changes: SyncEntityChanges,
    options: ReplaceAllOptions,
  ): Promise<void> {
    const db = await this.#openDb();
    const stores = [...SYNC_ENTITY_NAMES, STORE_LOCAL_OUTBOX, STORE_SYNC_META];
    const tx = db.transaction(stores, "readwrite");
    const metaStore = tx.objectStore(STORE_SYNC_META);
    const outboxStore = tx.objectStore(STORE_LOCAL_OUTBOX);
    const profilesStore = tx.objectStore("provider_profiles");

    const [meta, existingProfiles, outboxEntries] = await Promise.all([
      this.#readOrInitSyncMetaInTx(metaStore),
      idbRequestToPromise(profilesStore.getAll() as IDBRequest<SyncProviderProfileRecord[]>),
      idbRequestToPromise(outboxStore.getAll() as IDBRequest<OutboxEntry[]>),
    ]);

    const preservedLocalProfiles = existingProfiles
      .filter(isLocalOnlyProviderProfile)
      .map((profile) => ({ ...profile }));

    const snapshotByEntity = new Map<SyncEntityName, Map<string, SyncEntityRecord>>();
    for (const entity of SYNC_ENTITY_NAMES) {
      const records = changes[entity] as SyncEntityRecord[] | undefined;
      if (records === undefined) {
        continue;
      }
      const entityStore = tx.objectStore(entity);
      entityStore.clear();
      const snapshotMap = new Map<string, SyncEntityRecord>();
      snapshotByEntity.set(entity, snapshotMap);
      for (const record of records) {
        const cloned = normalizeSyncEntityRecord(
          entity,
          record as SyncEntityRecordMap[typeof entity],
        );
        entityStore.put(cloned);
        snapshotMap.set(cloned.id, cloned);
      }
    }

    const profileSnapshotMap = snapshotByEntity.get("provider_profiles");
    for (const localProfile of preservedLocalProfiles) {
      profilesStore.put(localProfile);
      profileSnapshotMap?.set(localProfile.id, localProfile);
    }

    // Re-overlay pending local_outbox entries that beat (or are absent from) the snapshot,
    // and prune losing outbox entries atomically in the same transaction.
    for (const entry of outboxEntries) {
      const snapshotRow = snapshotByEntity.get(entry.entity)?.get(entry.id);
      if (shouldOverlayOutboxOnSnapshot(entry, snapshotRow, meta.clientId)) {
        tx.objectStore(entry.entity).put(
          normalizeSyncEntityRecord(
            entry.entity,
            entry.record as SyncEntityRecordMap[typeof entry.entity],
          ),
        );
      } else {
        outboxStore.delete(entry.key);
      }
    }

    const syncedAt = options.syncedAt ?? this.#now();
    const nextMeta: SyncMetaState = {
      ...meta,
      cursor: options.headSeq,
      lastPullAt: syncedAt,
      lastSyncAt: syncedAt,
    };
    metaStore.put({ key: SYNC_META_KEY, value: nextMeta } satisfies StoredSyncMetaRow);

    await idbTransactionDone(tx);
  }

  async clearAllLocalData(): Promise<void> {
    const db = await this.#openDb();
    const stores = [
      ...SYNC_ENTITY_NAMES,
      STORE_LOCAL_SECRETS,
      STORE_VAULT_KEYS,
      STORE_SYNC_META,
      STORE_LOCAL_OUTBOX,
    ];
    const tx = db.transaction(stores, "readwrite");
    for (const storeName of stores) {
      tx.objectStore(storeName).clear();
    }
    const freshMeta = createInitialSyncMeta(this.#clientIdHint);
    tx.objectStore(STORE_SYNC_META).put({
      key: SYNC_META_KEY,
      value: freshMeta,
    } satisfies StoredSyncMetaRow);
    await idbTransactionDone(tx);
  }

  async close(): Promise<void> {
    const pending = this.#dbPromise;
    this.#dbPromise = null;
    if (pending) {
      try {
        const db = await pending;
        db.close();
      } catch {
        // Ignore open failure on close.
      }
    }
  }
}
