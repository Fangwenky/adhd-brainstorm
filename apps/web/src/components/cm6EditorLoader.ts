import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { EditorState, type Extension, Prec, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  MatchDecorator,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";

export interface Cm6SelectionRange {
  readonly anchor: number;
  readonly head: number;
}

export interface Cm6AnchorSpan {
  readonly targetNodeId: string;
  readonly from: number;
  readonly to: number;
}

export interface Cm6MountOptions {
  readonly parent: HTMLElement;
  readonly initialDoc: string;
  readonly placeholder: string;
  readonly ariaLabel: string;
  readonly disableTab: boolean;
  readonly saveOnModEnter: boolean;
  readonly firstLineAsTitle?: boolean;
  readonly initialAnchorSpans?: readonly Cm6AnchorSpan[];
  readonly initialClickCoords?: { readonly x: number; readonly y: number } | null;
  readonly initialCaretOffset?: number | null;
  readonly initialSelection?: Cm6SelectionRange | null;
  readonly autoFocus: boolean;
  /**
   * When true, skips calling `posAtCoords` / `view.focus()` inside `mountCm6Editor` so callers
   * can make the host container visible in DOM first and then invoke `positionAndFocus()` in `useLayoutEffect`.
   */
  readonly deferInitialFocus?: boolean;
  readonly onDocChanged: (nextDoc: string, composing: boolean) => void;
  readonly onCompositionEnd: (doc: string) => void;
  readonly onSaveAndExit: (doc: string) => void;
  readonly onAnchorsChange?: (mappedAnchors: readonly Cm6AnchorSpan[]) => void;
  readonly onAskAi?: (doc: string) => void;
  readonly onFocusChange: (focused: boolean) => void;
}

export interface Cm6MountedEditor {
  readonly getDoc: () => string;
  readonly getMappedAnchors: () => readonly Cm6AnchorSpan[];
  readonly isFocused: () => boolean;
  readonly isComposing: () => boolean;
  readonly setExternalDoc: (nextDoc: string) => void;
  readonly positionAndFocus: (options?: {
    readonly initialClickCoords?: { readonly x: number; readonly y: number } | null;
    readonly initialCaretOffset?: number | null;
    readonly selection?: Cm6SelectionRange | null;
  }) => void;
  readonly focus: () => void;
  readonly destroy: () => void;
}

const SYNTAX_DIM_MARK = Decoration.mark({ class: "md-syn" });
const ANCHOR_UNDERLINE_MARK = Decoration.mark({ class: "cm-anchor-mark" });
const SYNTAX_DIM_REGEX = /(?:^#{1,6} |\*\*|`|^\s*[-*] |^\d+\. )/gm;

function clampAnchorSpans(
  spans: readonly Cm6AnchorSpan[],
  docLength: number,
): readonly Cm6AnchorSpan[] {
  const valid: Cm6AnchorSpan[] = [];
  for (const span of spans) {
    const from = Math.max(0, Math.min(docLength, span.from));
    const to = Math.max(0, Math.min(docLength, span.to));
    if (to > from) {
      valid.push({ targetNodeId: span.targetNodeId, from, to });
    }
  }
  return valid;
}

function buildAnchorDecorations(spans: readonly Cm6AnchorSpan[]): DecorationSet {
  if (spans.length === 0) {
    return Decoration.none;
  }
  const sorted = [...spans].sort((a, b) => a.from - b.from || a.to - b.to);
  return Decoration.set(
    sorted.map((span) => ANCHOR_UNDERLINE_MARK.range(span.from, span.to)),
    true,
  );
}

/**
 * Builds the minimal CM6 extensions per Designer spec §3.2 & v0.4 §3.3 / §5.2:
 * - `firstLineTitle`: when enabled, decorates line 0 with `.md-h1` and displays placeholder.
 * - `anchorSpansField`: draws dotted anchor underlines (`cm-anchor-mark`) in edit mode and
 *   remaps UTF-16 anchor offsets live through `ChangeSet.mapPos`.
 * - `Mod-j` (`⌘J` / `Ctrl+J`) bound at highest priority with `preventDefault` (blocking browser Downloads).
 */
function buildUnifiedMarkdownSetup(options: {
  readonly placeholder: string;
  readonly ariaLabel: string;
  readonly disableTab: boolean;
  readonly saveOnModEnter: boolean;
  readonly firstLineAsTitle?: boolean;
  readonly initialAnchorSpans?: readonly Cm6AnchorSpan[];
  readonly isDestroyed?: () => boolean;
  readonly onDocChanged: (nextDoc: string, composing: boolean) => void;
  readonly onCompositionEnd: (doc: string) => void;
  readonly onSaveAndExit: (doc: string) => void;
  readonly onAnchorsChange?: (mappedAnchors: readonly Cm6AnchorSpan[]) => void;
  readonly onAskAi?: (doc: string) => void;
  readonly onFocusChange: (focused: boolean) => void;
}): {
  readonly extensions: Extension[];
  readonly anchorSpansField: StateField<readonly Cm6AnchorSpan[]>;
} {
  const firstLineTitleEnabled = options.firstLineAsTitle !== false;
  const initialAnchors = options.initialAnchorSpans ?? [];

  const anchorSpansField = StateField.define<readonly Cm6AnchorSpan[]>({
    create: (state) => clampAnchorSpans(initialAnchors, state.doc.length),
    update: (spans, tr) => {
      if (!tr.docChanged || spans.length === 0) {
        return spans;
      }
      const docLen = tr.state.doc.length;
      const mapped: Cm6AnchorSpan[] = [];
      for (const span of spans) {
        const nextFrom = tr.changes.mapPos(span.from, 1);
        const nextTo = tr.changes.mapPos(span.to, -1);
        const clampedFrom = Math.max(0, Math.min(docLen, nextFrom));
        const clampedTo = Math.max(0, Math.min(docLen, nextTo));
        if (clampedTo > clampedFrom) {
          mapped.push({
            targetNodeId: span.targetNodeId,
            from: clampedFrom,
            to: clampedTo,
          });
        }
      }
      return mapped;
    },
    provide: (field) =>
      EditorView.decorations.from(field, (spans) => buildAnchorDecorations(spans)),
  });

  const buildFirstLineDecorations = (view: EditorView): DecorationSet => {
    const line1 = view.state.doc.line(1);
    const isEmptyLine0 = line1.length === 0 && !view.composing;
    if (!firstLineTitleEnabled) {
      if (isEmptyLine0 && view.state.doc.lines === 1) {
        return Decoration.set([
          Decoration.line({
            class: "is-line0-empty",
            attributes: { "data-placeholder": options.placeholder },
          }).range(0),
        ]);
      }
      return Decoration.none;
    }
    const deco = isEmptyLine0
      ? Decoration.line({
          class: "md-h1 is-line0-empty",
          attributes: { "data-placeholder": options.placeholder },
        })
      : Decoration.line({ class: "md-h1" });
    return Decoration.set([deco.range(0)]);
  };

  const firstLineTitle = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private lastComposing: boolean;

      constructor(view: EditorView) {
        this.lastComposing = view.composing;
        this.decorations = buildFirstLineDecorations(view);
      }

      update(u: ViewUpdate) {
        if (u.docChanged || u.view.composing !== this.lastComposing) {
          this.lastComposing = u.view.composing;
          this.decorations = buildFirstLineDecorations(u.view);
        }
      }
    },
    { decorations: (v) => v.decorations },
  );

  const syntaxMatcher = new MatchDecorator({
    regexp: SYNTAX_DIM_REGEX,
    decorate: (add, from, to, match) => {
      const token = match[0] ?? "";
      // Only dim leading `# ` ATX markers on line 0 when firstLineAsTitle is active
      if (firstLineTitleEnabled && token.startsWith("#") && from !== 0) {
        return;
      }
      add(from, to, SYNTAX_DIM_MARK);
    },
  });

  const syntaxDim = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = syntaxMatcher.createDeco(view);
      }
      update(u: ViewUpdate) {
        this.decorations = syntaxMatcher.updateDeco(u, this.decorations);
      }
    },
    { decorations: (v) => v.decorations },
  );

  let imeKeyDownActive = false;

  const customKeyBindings = [
    ...(options.onAskAi
      ? [
          {
            key: "Mod-j",
            preventDefault: true,
            run: (view: EditorView) => {
              if (view.composing || imeKeyDownActive) {
                return false;
              }
              options.onAskAi?.(view.state.doc.toString());
              return true;
            },
          },
        ]
      : []),
    ...(options.saveOnModEnter
      ? [
          {
            key: "Mod-Enter",
            run: (view: EditorView) => {
              if (view.composing || imeKeyDownActive) {
                return false;
              }
              options.onAnchorsChange?.(view.state.field(anchorSpansField));
              options.onSaveAndExit(view.state.doc.toString());
              if (!options.isDestroyed?.()) {
                view.contentDOM.blur();
              }
              return true;
            },
          },
        ]
      : []),
    {
      key: "Escape",
      run: (view: EditorView) => {
        if (view.composing || imeKeyDownActive) {
          return false;
        }
        options.onAnchorsChange?.(view.state.field(anchorSpansField));
        options.onSaveAndExit(view.state.doc.toString());
        if (!options.isDestroyed?.()) {
          view.contentDOM.blur();
        }
        return true;
      },
    },
    ...(options.disableTab
      ? [
          {
            key: "Tab",
            run: () => true,
          },
          {
            key: "Shift-Tab",
            run: () => true,
          },
        ]
      : []),
  ];

  const updateListener = EditorView.updateListener.of((update) => {
    if (update.docChanged) {
      options.onAnchorsChange?.(update.state.field(anchorSpansField));
      options.onDocChanged(update.state.doc.toString(), update.view.composing);
    }
    if (update.focusChanged) {
      options.onFocusChange(update.view.hasFocus);
    }
  });

  const domHandlers = EditorView.domEventHandlers({
    dblclick: (event) => {
      event.stopPropagation();
      return false;
    },
    compositionend: (_event, view) => {
      imeKeyDownActive = false;
      queueMicrotask(() => {
        if (options.isDestroyed?.()) {
          return;
        }
        options.onAnchorsChange?.(view.state.field(anchorSpansField));
        options.onCompositionEnd(view.state.doc.toString());
      });
      return false;
    },
    keyup: () => {
      imeKeyDownActive = false;
      return false;
    },
    keydown: (event, view) => {
      const isIme = Boolean(event.isComposing || event.keyCode === 229 || view.composing);
      imeKeyDownActive = isIme;
      if (
        !isIme &&
        options.onAskAi &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "j"
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          options.onAskAi(view.state.doc.toString());
        }
        return true;
      }
      if (event.key === "Escape" || event.code === "Escape") {
        event.stopPropagation();
      }
      return false;
    },
  });

  const editorAttrs = EditorView.editorAttributes.of({
    class: "md-editor",
  });

  const editorTheme = EditorView.theme({
    "&.cm-focused": {
      outline: "none",
    },
  });

  const contentAttrs = EditorView.contentAttributes.of({
    "aria-label": options.ariaLabel,
    "aria-multiline": "true",
    role: "textbox",
    spellcheck: "false",
  });

  const filteredDefaultKeymap = defaultKeymap.filter(
    (binding) =>
      binding.key !== "Escape" &&
      !(options.saveOnModEnter && binding.key === "Mod-Enter") &&
      !(options.onAskAi && binding.key === "Mod-j"),
  );

  return {
    anchorSpansField,
    extensions: [
      history(),
      anchorSpansField,
      Prec.highest(domHandlers),
      Prec.highest(keymap.of(customKeyBindings)),
      keymap.of([...filteredDefaultKeymap, ...historyKeymap]),
      EditorView.lineWrapping,
      firstLineTitle,
      syntaxDim,
      updateListener,
      editorAttrs,
      editorTheme,
      contentAttrs,
    ],
  };
}

export function buildUnifiedMarkdownExtensions(
  options: Parameters<typeof buildUnifiedMarkdownSetup>[0],
): Extension[] {
  return buildUnifiedMarkdownSetup(options).extensions;
}

export function mountCm6Editor(options: Cm6MountOptions): Cm6MountedEditor {
  let destroyed = false;
  const { extensions, anchorSpansField } = buildUnifiedMarkdownSetup({
    placeholder: options.placeholder,
    ariaLabel: options.ariaLabel,
    disableTab: options.disableTab,
    saveOnModEnter: options.saveOnModEnter,
    firstLineAsTitle: options.firstLineAsTitle,
    initialAnchorSpans: options.initialAnchorSpans,
    isDestroyed: () => destroyed,
    onDocChanged: options.onDocChanged,
    onCompositionEnd: options.onCompositionEnd,
    onSaveAndExit: options.onSaveAndExit,
    onAnchorsChange: options.onAnchorsChange,
    onAskAi: options.onAskAi,
    onFocusChange: options.onFocusChange,
  });

  const state = EditorState.create({
    doc: options.initialDoc,
    extensions,
  });

  const view = new EditorView({
    state,
    parent: options.parent,
  });

  const positionAndFocus = (focusOpts?: {
    readonly initialClickCoords?: { readonly x: number; readonly y: number } | null;
    readonly initialCaretOffset?: number | null;
    readonly selection?: Cm6SelectionRange | null;
  }) => {
    const docLen = view.state.doc.length;
    if (focusOpts?.selection) {
      const anchor = Math.max(0, Math.min(docLen, focusOpts.selection.anchor));
      const head = Math.max(0, Math.min(docLen, focusOpts.selection.head));
      view.dispatch({
        selection: { anchor, head },
        effects: EditorView.scrollIntoView(head, { yMargin: 24 }),
      });
      view.focus();
      return;
    }
    if (focusOpts?.initialCaretOffset !== undefined && focusOpts.initialCaretOffset !== null) {
      const clamped = Math.max(0, Math.min(docLen, focusOpts.initialCaretOffset));
      view.dispatch({
        selection: { anchor: clamped },
        effects: EditorView.scrollIntoView(clamped, { yMargin: 24 }),
      });
      view.focus();
      return;
    }
    let targetPos: number | null = null;
    if (focusOpts?.initialClickCoords) {
      targetPos = view.posAtCoords(focusOpts.initialClickCoords);
    }
    if (targetPos !== null) {
      view.dispatch({
        selection: { anchor: targetPos },
        effects: EditorView.scrollIntoView(targetPos, { yMargin: 24 }),
      });
    } else if (options.firstLineAsTitle === false) {
      view.dispatch({
        selection: { anchor: docLen },
        effects: EditorView.scrollIntoView(docLen, { yMargin: 24 }),
      });
    } else {
      const firstLineEnd = view.state.doc.line(1).to;
      view.dispatch({
        selection: { anchor: firstLineEnd },
        effects: EditorView.scrollIntoView(firstLineEnd, { yMargin: 24 }),
      });
    }
    view.focus();
  };

  if (options.autoFocus && !options.deferInitialFocus) {
    positionAndFocus({
      initialClickCoords: options.initialClickCoords,
      initialCaretOffset: options.initialCaretOffset,
      selection: options.initialSelection,
    });
  }

  return {
    getDoc: () => view.state.doc.toString(),
    getMappedAnchors: () => view.state.field(anchorSpansField),
    isFocused: () => view.hasFocus,
    isComposing: () => view.composing,
    setExternalDoc: (nextDoc: string) => {
      if (view.hasFocus || view.composing) {
        return;
      }
      const current = view.state.doc.toString();
      if (current === nextDoc) {
        return;
      }
      view.dispatch({
        changes: { from: 0, to: current.length, insert: nextDoc },
      });
    },
    positionAndFocus,
    focus: () => {
      const head = view.state.selection.main.head;
      view.dispatch({ effects: EditorView.scrollIntoView(head, { yMargin: 24 }) });
      view.focus();
    },
    destroy: () => {
      destroyed = true;
      view.destroy();
    },
  };
}
