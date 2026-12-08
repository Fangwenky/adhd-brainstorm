import { type FormEvent, useEffect, useState } from "react";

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

export interface ExportDrawerProps {
  readonly open: boolean;
  readonly hasActiveWorkspace: boolean;
  readonly activeWorkspaceTitle: string | null;
  readonly workspaceCount: number;
  readonly onClose: () => void;
  readonly onExportCurrentWorkspace: () => void;
  readonly onExportAtlas: () => void;
  readonly onCreateBlankWorkspace: (title?: string) => Promise<void>;
  readonly onResetDemoDataset: () => Promise<void>;
}

export function ExportDrawer({
  open,
  hasActiveWorkspace,
  activeWorkspaceTitle,
  workspaceCount,
  onClose,
  onExportCurrentWorkspace,
  onExportAtlas,
  onCreateBlankWorkspace,
  onResetDemoDataset,
}: ExportDrawerProps) {
  const [blankTitle, setBlankTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setError(null);
      setNotice(null);
    }
  }, [open]);

  if (!open) {
    return null;
  }

  const handleCreateBlank = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await onCreateBlankWorkspace(blankTitle.trim() || undefined);
      setBlankTitle("");
      setNotice("已创建全新空白子画布");
    } catch (err) {
      setError(err instanceof Error ? err.message : "新建空白画布失败");
    } finally {
      setBusy(false);
    }
  };

  const handleResetDemo = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await onResetDemoDataset();
      setNotice("已重置为默认演示知识网络");
    } catch (err) {
      setError(err instanceof Error ? err.message : "重置演示知识网络失败");
    } finally {
      setBusy(false);
    }
  };

  const workspaceDisplayTitle = activeWorkspaceTitle?.trim() || "未命名画布";

  return (
    <aside
      className="drawer"
      role="dialog"
      aria-label="导出与画布管理抽屉"
      onKeyDown={(e) => {
        if (isImeComposingEvent(e)) return;
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="drawer__header">
        <div className="drawer__title-row">
          <h2 className="drawer__title">导出与画布</h2>
          <span className="drawer__badge">{workspaceCount} 主题</span>
        </div>
        <button type="button" className="drawer__close" onClick={onClose} aria-label="关闭导出抽屉">
          关闭
        </button>
      </div>

      <section className="drawer__section">
        <div className="drawer__section-head">纯前端 Markdown 导出（Obsidian 兼容）</div>
        <p className="drawer__desc">
          按有向无环图（DAG）拓扑顺序导出提问、划词引文、自由笔记、时间线待办清单与跨分支关联。
        </p>
        <div className="drawer__stack">
          <button
            type="button"
            className="drawer__btn-primary"
            disabled={!hasActiveWorkspace}
            onClick={() => {
              setError(null);
              onExportCurrentWorkspace();
              setNotice(`已导出子画布「${workspaceDisplayTitle}」(.md)`);
            }}
          >
            导出当前子画布 (.md)
          </button>
          <button
            type="button"
            className="drawer__btn-ghost"
            onClick={() => {
              setError(null);
              onExportAtlas();
              setNotice("已导出整个知识总图谱 (.md)");
            }}
          >
            导出整个总图谱 (.md)
          </button>
        </div>
      </section>

      <section className="drawer__section">
        <div className="drawer__section-head">画布管理</div>
        <form className="drawer__form" onSubmit={(e) => void handleCreateBlank(e)}>
          <label className="drawer__field">
            <span className="drawer__label">空白画布名称（可选）</span>
            <input
              type="text"
              className="drawer__input"
              aria-label="空白画布名称"
              value={blankTitle}
              onChange={(e) => setBlankTitle(e.target.value)}
              placeholder="例如 新研究专题"
            />
          </label>
          <div className="drawer__stack">
            <button type="submit" className="drawer__btn-ghost" disabled={busy}>
              新建空白画布
            </button>
            <button
              type="button"
              className="drawer__btn-ghost"
              disabled={busy}
              onClick={() => void handleResetDemo()}
            >
              重置演示知识网络
            </button>
          </div>
        </form>
      </section>

      {error ? (
        <div className="drawer__error" role="alert">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="drawer__notice" role="status">
          {notice}
        </div>
      ) : null}
    </aside>
  );
}
