import type { ThemeId } from "@adhd-brainstorm/shared";
import type { PortalTransitionStyle } from "../canvas/portalFlip.js";

export interface LabTuningParams {
  ka: number;
  kl: number;
  c: number;
  enterK: number;
  enterC: number;
  exitK: number;
  exitC: number;
  transitionStyle: PortalTransitionStyle;
}

export interface LabPanelProps {
  readonly params: LabTuningParams;
  readonly theme: ThemeId;
  readonly reducedMotion: boolean;
  readonly onUpdateParams: (patch: Partial<LabTuningParams>) => void;
  readonly onResetParams: () => void;
  readonly onChangeTheme: (theme: ThemeId) => void;
  readonly onToggleReducedMotion: (reduced: boolean) => void;
}

export function LabPanel({
  params,
  theme,
  reducedMotion,
  onUpdateParams,
  onResetParams,
  onChangeTheme,
  onToggleReducedMotion,
}: LabPanelProps) {
  return (
    <aside className="lab-panel" aria-label="手感实验调参面板">
      <div className="lab-panel__header">
        <span className="lab-panel__title">LAB · 手感调参</span>
        <button type="button" className="card__action-btn" onClick={onResetParams}>
          重置默认
        </button>
      </div>

      <div className="lab-panel__section">
        <span className="lab-panel__section-label">主题 Theme</span>
        <div className="lab-panel__segmented">
          <button
            type="button"
            className={`lab-panel__seg-btn ${theme === "paper" ? "is-active" : ""}`}
            onClick={() => onChangeTheme("paper")}
          >
            纸白 Paper
          </button>
          <button
            type="button"
            className={`lab-panel__seg-btn ${theme === "star" ? "is-active" : ""}`}
            onClick={() => onChangeTheme("star")}
          >
            星图 Starfield
          </button>
        </div>
      </div>

      <div className="lab-panel__section">
        <span className="lab-panel__section-label">转场方案 Transition</span>
        <div className="lab-panel__segmented">
          <button
            type="button"
            className={`lab-panel__seg-btn ${params.transitionStyle === "portal" ? "is-active" : ""}`}
            onClick={() => onUpdateParams({ transitionStyle: "portal" })}
          >
            门户翻转 56°
          </button>
          <button
            type="button"
            className={`lab-panel__seg-btn ${params.transitionStyle === "classic180" ? "is-active" : ""}`}
            onClick={() => onUpdateParams({ transitionStyle: "classic180" })}
          >
            180° 翻转对比
          </button>
        </div>
      </div>

      <div className="lab-panel__section">
        <span className="lab-panel__section-label">减弱动效 Reduced Motion</span>
        <div className="lab-panel__segmented">
          <button
            type="button"
            className={`lab-panel__seg-btn ${!reducedMotion ? "is-active" : ""}`}
            onClick={() => onToggleReducedMotion(false)}
          >
            完整弹簧
          </button>
          <button
            type="button"
            className={`lab-panel__seg-btn ${reducedMotion ? "is-active" : ""}`}
            onClick={() => onToggleReducedMotion(true)}
          >
            减弱 140ms
          </button>
        </div>
      </div>

      <div className="lab-panel__section">
        <span className="lab-panel__section-label">网络弹性 Network Springs</span>
        <label className="lab-panel__row">
          <span className="lab-panel__row-head">
            <span>KA 锚定刚度</span>
            <span>{params.ka}</span>
          </span>
          <input
            type="range"
            className="lab-panel__slider"
            min={10}
            max={48}
            step={1}
            value={params.ka}
            onChange={(e) => onUpdateParams({ ka: Number(e.target.value) })}
          />
        </label>
        <label className="lab-panel__row">
          <span className="lab-panel__row-head">
            <span>KL 邻接耦合</span>
            <span>{params.kl}</span>
          </span>
          <input
            type="range"
            className="lab-panel__slider"
            min={10}
            max={60}
            step={1}
            value={params.kl}
            onChange={(e) => onUpdateParams({ kl: Number(e.target.value) })}
          />
        </label>
        <label className="lab-panel__row">
          <span className="lab-panel__row-head">
            <span>C 阻尼系数</span>
            <span>{params.c}</span>
          </span>
          <input
            type="range"
            className="lab-panel__slider"
            min={4}
            max={20}
            step={1}
            value={params.c}
            onChange={(e) => onUpdateParams({ c: Number(e.target.value) })}
          />
        </label>
      </div>

      <div className="lab-panel__section">
        <span className="lab-panel__section-label">门户弹簧 Portal Springs</span>
        <label className="lab-panel__row">
          <span className="lab-panel__row-head">
            <span>Enter k / c</span>
            <span>
              {params.enterK} / {params.enterC}
            </span>
          </span>
          <input
            type="range"
            className="lab-panel__slider"
            min={100}
            max={320}
            step={5}
            value={params.enterK}
            onChange={(e) => onUpdateParams({ enterK: Number(e.target.value) })}
          />
        </label>
        <label className="lab-panel__row">
          <span className="lab-panel__row-head">
            <span>Exit k / c</span>
            <span>
              {params.exitK} / {params.exitC}
            </span>
          </span>
          <input
            type="range"
            className="lab-panel__slider"
            min={120}
            max={340}
            step={5}
            value={params.exitK}
            onChange={(e) => onUpdateParams({ exitK: Number(e.target.value) })}
          />
        </label>
      </div>
    </aside>
  );
}
