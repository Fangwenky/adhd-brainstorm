import {
  type CanvasNode,
  type CanvasNodeKind,
  TABLE_BOUNDS,
  type TableColumn,
  type TableData,
  type TableRow,
} from "@adhd-brainstorm/shared";
import { type FormEvent, memo, useEffect, useState } from "react";
import { generateStorageId } from "../adapters/storage.js";
import type { AvailableModelOption } from "./AiBranchCard.js";
import { CARD_KIND_META, CardKindGlyph, ORDERED_CARD_KINDS } from "./CardKindGlyph.js";

export type TimelineRangePreset = "week" | "two_weeks" | "month";

export interface ActiveTableCell {
  readonly rowIdx: number;
  readonly colIdx: number;
}

export interface RightInspectorSidebarProps {
  readonly node: CanvasNode | null;
  readonly availableModels: readonly AvailableModelOption[];
  readonly activeTableCell: ActiveTableCell | null;
  readonly tableStreaming: boolean;
  readonly tableAiError: string | null;
  readonly lossyConversionHint: boolean;
  readonly inert?: boolean;
  readonly onConvertKind: (nodeId: string, targetKind: CanvasNodeKind) => void;
  readonly onToggleRoot: (nodeId: string) => void;
  readonly onSwitchAiModel: (nodeId: string, profileId: string, model: string) => void;
  readonly onToggleAiCollapsed: (nodeId: string, collapsed: boolean) => void;
  readonly onRetryAi: (nodeId: string) => void;
  readonly onResendAi: (nodeId: string, prompt: string) => void;
  readonly onForkAi: (nodeId: string, prompt: string) => void;
  readonly onUpdateTable: (nodeId: string, patch: { title?: string; table?: TableData }) => void;
  readonly onGenerateTableWithAi: (nodeId: string, prompt: string) => void;
  readonly onAbortTableStream: (nodeId: string) => void;
  readonly onUpdateTimelineRange: (nodeId: string, preset: TimelineRangePreset) => void;
  readonly onUpdateTimelineLane: (nodeId: string, lane: string) => void;
  readonly onAddTimelineTask: (
    nodeId: string,
    input: { readonly title: string; readonly startRatio: number; readonly endRatio: number },
  ) => void;
  readonly onDeleteNode: (nodeId: string) => void;
}

function isImeComposingEvent(e: {
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number };
}): boolean {
  return Boolean(
    e.isComposing ||
      e.nativeEvent?.isComposing ||
      e.keyCode === 229 ||
      e.nativeEvent?.keyCode === 229,
  );
}

function readOwnCell(row: TableRow, colId: string): string {
  return Object.hasOwn(row.cells, colId) ? (row.cells[colId] ?? "") : "";
}

function inferTimelinePreset(startAt: number, endAt: number): TimelineRangePreset {
  const days = Math.max(1, Math.round((endAt - startAt) / (24 * 60 * 60 * 1000)));
  if (days >= 24) return "month";
  if (days >= 11) return "two_weeks";
  return "week";
}

export const RightInspectorSidebar = memo(function RightInspectorSidebar({
  node,
  availableModels,
  activeTableCell,
  tableStreaming,
  tableAiError,
  lossyConversionHint,
  inert = false,
  onConvertKind,
  onToggleRoot,
  onSwitchAiModel,
  onToggleAiCollapsed,
  onRetryAi,
  onResendAi,
  onForkAi,
  onUpdateTable,
  onGenerateTableWithAi,
  onAbortTableStream,
  onUpdateTimelineRange,
  onUpdateTimelineLane,
  onAddTimelineTask,
  onDeleteNode,
}: RightInspectorSidebarProps) {
  const [tableAiOpen, setTableAiOpen] = useState(false);
  const [tableAiPrompt, setTableAiPrompt] = useState("");
  const [timelineTaskDraft, setTimelineTaskDraft] = useState("");
  const [laneDraft, setLaneDraft] = useState("");

  const nodeId = node?.id ?? null;
  const nodeKind = node?.kind ?? null;
  const nodeTimelineLane = node?.kind === "timeline_task" ? node.timeline.lane : "";
  const nodePrompt = node?.prompt ?? "";

  // Reset transient panel & draft states ONLY when node identity or kind changes (P1-5).
  useEffect(() => {
    void nodeId;
    void nodeKind;
    setTableAiOpen(false);
    setTimelineTaskDraft("");
  }, [nodeId, nodeKind]);

  // Synchronize table AI prompt independently so submitting does NOT collapse the AI form.
  useEffect(() => {
    void nodeId;
    setTableAiPrompt(nodeKind === "table" ? nodePrompt : "");
  }, [nodeId, nodeKind, nodePrompt]);

  // Synchronize timeline lane draft independently so lane edits never wipe timelineTaskDraft.
  useEffect(() => {
    void nodeId;
    void nodeKind;
    setLaneDraft(nodeTimelineLane);
  }, [nodeId, nodeKind, nodeTimelineLane]);

  if (!node) {
    return null;
  }

  const handleTableAddRow = () => {
    if (node.kind !== "table" || tableStreaming) return;
    if (node.table.rows.length >= TABLE_BOUNDS.maxRows) return;
    const insertIdx =
      activeTableCell !== null
        ? Math.min(node.table.rows.length, activeTableCell.rowIdx + 1)
        : node.table.rows.length;
    const cells: Record<string, string> = {};
    for (const col of node.table.columns) {
      cells[col.id] = "";
    }
    const newRow: TableRow = { id: generateStorageId("row"), cells };
    const nextRows = [
      ...node.table.rows.slice(0, insertIdx),
      newRow,
      ...node.table.rows.slice(insertIdx),
    ];
    onUpdateTable(node.id, { table: { ...node.table, rows: nextRows } });
  };

  const handleTableDeleteRow = () => {
    if (node.kind !== "table" || tableStreaming) return;
    if (node.table.rows.length <= 1) return;
    const targetIdx =
      activeTableCell !== null && activeTableCell.rowIdx < node.table.rows.length
        ? activeTableCell.rowIdx
        : node.table.rows.length - 1;
    const targetRow = node.table.rows[targetIdx];
    if (!targetRow) return;
    const nextRows = node.table.rows.filter((r) => r.id !== targetRow.id);
    onUpdateTable(node.id, { table: { ...node.table, rows: nextRows } });
  };

  const handleTableAddCol = () => {
    if (node.kind !== "table" || tableStreaming) return;
    if (node.table.columns.length >= TABLE_BOUNDS.maxColumns) return;
    const insertIdx =
      activeTableCell !== null
        ? Math.min(node.table.columns.length, activeTableCell.colIdx + 1)
        : node.table.columns.length;
    const newColId = generateStorageId("col");
    const newCol: TableColumn = {
      id: newColId,
      label: `列 ${node.table.columns.length + 1}`,
    };
    const nextColumns = [
      ...node.table.columns.slice(0, insertIdx),
      newCol,
      ...node.table.columns.slice(insertIdx),
    ];
    const nextRows = node.table.rows.map((row) => ({
      ...row,
      cells: { ...row.cells, [newColId]: "" },
    }));
    onUpdateTable(node.id, {
      table: { ...node.table, columns: nextColumns, rows: nextRows },
    });
  };

  const handleTableDeleteCol = () => {
    if (node.kind !== "table" || tableStreaming) return;
    if (node.table.columns.length <= 1) return;
    const targetIdx =
      activeTableCell !== null && activeTableCell.colIdx < node.table.columns.length
        ? activeTableCell.colIdx
        : node.table.columns.length - 1;
    const targetCol = node.table.columns[targetIdx];
    if (!targetCol) return;
    const nextColumns = node.table.columns.filter((c) => c.id !== targetCol.id);
    const nextRows = node.table.rows.map((row) => {
      const cleanedCells: Record<string, string> = {};
      for (const col of nextColumns) {
        cleanedCells[col.id] = readOwnCell(row, col.id);
      }
      return { id: row.id, cells: cleanedCells };
    });
    onUpdateTable(node.id, {
      table: { ...node.table, columns: nextColumns, rows: nextRows },
    });
  };

  const handleSubmitTableAi = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = tableAiPrompt.trim();
    if (!trimmed || node.kind !== "table") return;
    onGenerateTableWithAi(node.id, trimmed);
  };

  const handleSubmitTimelineTask = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = timelineTaskDraft.trim();
    if (!trimmed || node.kind !== "timeline_task") return;
    onAddTimelineTask(node.id, {
      title: trimmed,
      startRatio: 0.2,
      endRatio: 0.65,
    });
    setTimelineTaskDraft("");
  };

  const aiIsActiveRun =
    node.kind === "ai_branch" &&
    (node.aiMeta.status === "streaming" || node.aiMeta.status === "queued");
  const aiIsDraft = node.kind === "ai_branch" && node.aiMeta.status === "draft";
  const aiHasPrompt = node.kind === "ai_branch" && node.prompt.trim().length > 0;

  const modelSelectOptions =
    node.kind === "ai_branch"
      ? (() => {
          const list = availableModels.map((opt) => ({
            value: `${opt.profileId}::${opt.model}`,
            profileId: opt.profileId,
            model: opt.model,
            label: `${opt.name} · ${opt.model}`,
          }));
          const currentValue = `${node.aiMeta.providerId}::${node.aiMeta.model}`;
          if (!list.some((item) => item.value === currentValue)) {
            list.unshift({
              value: currentValue,
              profileId: node.aiMeta.providerId,
              model: node.aiMeta.model,
              label: node.aiMeta.model || "默认模型",
            });
          }
          return list;
        })()
      : [];

  const noteCharCount = node.kind === "note" ? node.content.length : 0;
  const noteLineCount =
    node.kind === "note"
      ? node.content.length === 0
        ? 0
        : node.content.replace(/\r\n?/g, "\n").split("\n").length
      : 0;

  const timelinePreset =
    node.kind === "timeline_task"
      ? inferTimelinePreset(node.timeline.startAt, node.timeline.endAt)
      : "week";

  return (
    <aside
      className="side-panel right-inspector is-open"
      data-right-inspector="true"
      data-inspector-node-id={node.id}
      data-ui-overlay="true"
      aria-label="卡片检查器"
      inert={inert}
      aria-hidden={inert || undefined}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="side-panel__head">
        <span className="side-panel__title">卡片</span>
        <span className="side-panel__spacer" />
        <kbd className="right-inspector__esc">Esc 退出编辑</kbd>
      </div>

      <div className="side-panel__body right-inspector__body">
        <div className="right-inspector__section-label">形态</div>
        <fieldset className="kind-tile-grid unstyled-fieldset" aria-label="切换卡片形态">
          {ORDERED_CARD_KINDS.map((kind) => {
            const active = node.kind === kind;
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={active}
                data-inspector-kind={kind}
                className={`kind-tile ${active ? "is-active" : ""}`}
                onClick={() => {
                  if (!active) {
                    onConvertKind(node.id, kind);
                  }
                }}
              >
                <CardKindGlyph kind={kind} size={12} />
                <span>{CARD_KIND_META[kind].label}</span>
              </button>
            );
          })}
        </fieldset>

        {lossyConversionHint ? (
          <div className="right-inspector__hint" role="status" data-lossy-hint="true">
            已保留原内容，可撤销
          </div>
        ) : null}

        <div className="right-inspector__section-label">属性</div>
        <div className="right-inspector__row">
          <span>设为根节点</span>
          <button
            type="button"
            role="switch"
            aria-label="设为根节点"
            aria-checked={node.isRoot}
            data-inspector-root-switch="true"
            className={`toggle-switch ${node.isRoot ? "is-on" : ""}`}
            onClick={() => onToggleRoot(node.id)}
          />
        </div>

        {node.kind === "ai_branch" ? (
          <>
            <div className="right-inspector__section-label">AI 问答</div>
            <div className="right-inspector__row right-inspector__row--stack">
              <label className="right-inspector__field">
                <span className="right-inspector__field-label">模型</span>
                <select
                  className="drawer__input right-inspector__select"
                  aria-label="卡片模型"
                  disabled={aiIsActiveRun}
                  value={`${node.aiMeta.providerId}::${node.aiMeta.model}`}
                  onChange={(e) => {
                    const selected = modelSelectOptions.find((opt) => opt.value === e.target.value);
                    if (selected) {
                      onSwitchAiModel(node.id, selected.profileId, selected.model);
                    }
                  }}
                >
                  {modelSelectOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="right-inspector__row">
              <span>默认显示</span>
              <fieldset className="seg-control unstyled-fieldset" aria-label="AI 卡片默认显示">
                <button
                  type="button"
                  aria-pressed={node.collapsed}
                  className={`seg-control__btn ${node.collapsed ? "is-active" : ""}`}
                  onClick={() => onToggleAiCollapsed(node.id, true)}
                >
                  要点
                </button>
                <button
                  type="button"
                  aria-pressed={!node.collapsed}
                  className={`seg-control__btn ${!node.collapsed ? "is-active" : ""}`}
                  onClick={() => onToggleAiCollapsed(node.id, false)}
                >
                  完整
                </button>
              </fieldset>
            </div>

            <div className="right-inspector__actions">
              <button
                type="button"
                className="drawer__btn-ghost"
                aria-label="检查器：重试"
                disabled={aiIsDraft || aiIsActiveRun || !aiHasPrompt}
                onClick={() => onRetryAi(node.id)}
              >
                重试
              </button>
              <button
                type="button"
                className="drawer__btn-ghost"
                aria-label="检查器：原地重发"
                disabled={aiIsDraft || !aiHasPrompt}
                onClick={() => onResendAi(node.id, node.prompt)}
              >
                原地重发
              </button>
              <button
                type="button"
                className="drawer__btn-ghost"
                aria-label="检查器：分叉新答"
                disabled={aiIsDraft || !aiHasPrompt}
                onClick={() => onForkAi(node.id, node.prompt)}
              >
                分叉新答
              </button>
            </div>
          </>
        ) : null}

        {node.kind === "table" ? (
          <>
            <div className="right-inspector__section-label">表格</div>
            <div className="right-inspector__row">
              <span>尺寸</span>
              <span className="right-inspector__meta-val" data-inspector-table-dims>
                {node.table.columns.length} 列 × {node.table.rows.length} 行
              </span>
            </div>

            <div className="right-inspector__row">
              <span>行与列</span>
              <fieldset className="seg-control unstyled-fieldset" aria-label="表格行列操作">
                <button
                  type="button"
                  className="seg-control__btn"
                  disabled={tableStreaming || node.table.rows.length >= TABLE_BOUNDS.maxRows}
                  onClick={handleTableAddRow}
                >
                  + 行
                </button>
                <button
                  type="button"
                  className="seg-control__btn"
                  disabled={tableStreaming || node.table.columns.length >= TABLE_BOUNDS.maxColumns}
                  onClick={handleTableAddCol}
                >
                  + 列
                </button>
                <button
                  type="button"
                  className="seg-control__btn"
                  disabled={tableStreaming || node.table.rows.length <= 1}
                  onClick={handleTableDeleteRow}
                >
                  − 行
                </button>
                <button
                  type="button"
                  className="seg-control__btn"
                  disabled={tableStreaming || node.table.columns.length <= 1}
                  onClick={handleTableDeleteCol}
                >
                  − 列
                </button>
              </fieldset>
            </div>

            <div className="right-inspector__row">
              <span>由 AI 生成</span>
              <button
                type="button"
                className="right-inspector__link-btn"
                aria-expanded={tableAiOpen}
                onClick={() => setTableAiOpen((prev) => !prev)}
              >
                {tableAiOpen ? "收起" : "描述表格 ›"}
              </button>
            </div>

            {tableAiOpen ? (
              <form className="right-inspector__subform" onSubmit={handleSubmitTableAi}>
                <input
                  type="text"
                  className="drawer__input"
                  aria-label="由 AI 生成表格"
                  placeholder="例如：对比 3 种学习策略…"
                  value={tableAiPrompt}
                  disabled={tableStreaming}
                  onChange={(e) => setTableAiPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingEvent(e)) return;
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setTableAiOpen(false);
                    }
                  }}
                />
                <div className="right-inspector__subform-actions">
                  {tableStreaming ? (
                    <button
                      type="button"
                      className="drawer__btn-ghost"
                      onClick={() => onAbortTableStream(node.id)}
                    >
                      停止生成
                    </button>
                  ) : (
                    <button
                      type="submit"
                      className="drawer__btn-primary"
                      disabled={tableAiPrompt.trim().length === 0}
                    >
                      开始生成
                    </button>
                  )}
                </div>
                {tableAiError ? (
                  <div className="drawer__error" role="status">
                    {tableAiError}
                  </div>
                ) : null}
              </form>
            ) : null}
          </>
        ) : null}

        {node.kind === "note" ? (
          <>
            <div className="right-inspector__section-label">笔记</div>
            <div className="right-inspector__row">
              <span>字数统计</span>
              <span className="right-inspector__meta-val">
                {noteCharCount} 字 · {noteLineCount} 行
              </span>
            </div>
          </>
        ) : null}

        {node.kind === "timeline_task" ? (
          <>
            <div className="right-inspector__section-label">时间线</div>
            <div className="right-inspector__row">
              <span>时间范围</span>
              <fieldset className="seg-control unstyled-fieldset" aria-label="时间线范围">
                {(
                  [
                    ["week", "本周"],
                    ["two_weeks", "两周"],
                    ["month", "本月"],
                  ] as const
                ).map(([presetId, presetLabel]) => (
                  <button
                    key={presetId}
                    type="button"
                    aria-pressed={timelinePreset === presetId}
                    className={`seg-control__btn ${timelinePreset === presetId ? "is-active" : ""}`}
                    onClick={() => onUpdateTimelineRange(node.id, presetId)}
                  >
                    {presetLabel}
                  </button>
                ))}
              </fieldset>
            </div>

            <div className="right-inspector__row right-inspector__row--stack">
              <label className="right-inspector__field">
                <span className="right-inspector__field-label">泳道名称</span>
                <input
                  type="text"
                  className="drawer__input"
                  aria-label="时间线分组名称"
                  placeholder="例如：本周专题"
                  value={laneDraft}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setLaneDraft(nextVal);
                    onUpdateTimelineLane(node.id, nextVal);
                  }}
                />
              </label>
            </div>

            <form className="right-inspector__subform" onSubmit={handleSubmitTimelineTask}>
              <input
                type="text"
                className="drawer__input"
                aria-label="快速添加时间线任务"
                placeholder="输入新任务标题…"
                value={timelineTaskDraft}
                onChange={(e) => setTimelineTaskDraft(e.target.value)}
              />
              <div className="right-inspector__subform-actions">
                <button
                  type="submit"
                  className="drawer__btn-ghost"
                  disabled={timelineTaskDraft.trim().length === 0}
                >
                  + 添加任务
                </button>
              </div>
            </form>
          </>
        ) : null}
      </div>

      <div className="side-panel__foot">
        <button
          type="button"
          className="right-inspector__delete-btn"
          data-inspector-delete="true"
          onClick={() => onDeleteNode(node.id)}
        >
          删除卡片
        </button>
      </div>
    </aside>
  );
});
