import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { EditorState, type Extension } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  MatchDecorator,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";

export interface Cm6MountOptions {
  readonly parent: HTMLElement;
  readonly initialDoc: string;
  readonly placeholder: string;
  readonly ariaLabel: string;
  readonly disableTab: boolean;
  readonly saveOnModEnter: boolean;
  readonly initialClickCoords?: { readonly x: number; readonly y: number } | null;
  readonly autoFocus: boolean;
  readonly onDocChanged: (nextDoc: string, composing: boolean) => void;
  readonly onCompositionEnd: (doc: string) => void;
  readonly onSaveAndExit: (doc: string) => void;
  readonly onFocusChange: (focused: boolean) => void;
}

export interface Cm6MountedEditor {
  readonly getDoc: () => string;
  readonly isFocused: () => boolean;
  readonly isComposing: () => boolean;
  readonly setExternalDoc: (nextDoc: string) => void;
  readonly focus: () => void;
  readonly destroy: () => void;
}

const SYNTAX_DIM_MARK = Decoration.mark({ class: "md-syn" });
const SYNTAX_DIM_REGEX = /(?:^#{1,6} |\*\*|`|^\s*[-*] |^\d+\. )/gm;

/**
 * Builds the minimal CM6 extensions per Designer spec §3.2:
 * - `firstLineTitle`: always decorates line 0 with `.md-h1` (regardless of `# `),
 *   and displays line-0 placeholder when line 0 is empty and not composing.
 * - `syntaxDim`: lightweight `MatchDecorator` dimming `# ` (line 0 only), `**`, `` ` ``,
 *   list markers `- ` / `* ` / `1. ` without pulling in `@codemirror/lang-markdown`.
 */
export function buildUnifiedMarkdownExtensions(options: {
  readonly placeholder: string;
  readonly ariaLabel: string;
  readonly disableTab: boolean;
  readonly saveOnModEnter: boolean;
  readonly onDocChanged: (nextDoc: string, composing: boolean) => void;
  readonly onCompositionEnd: (doc: string) => void;
  readonly onSaveAndExit: (doc: string) => void;
  readonly onFocusChange: (focused: boolean) => void;
}): Extension[] {
  const buildFirstLineDecorations = (view: EditorView): DecorationSet => {
    const line1 = view.state.doc.line(1);
    const isEmptyLine0 = line1.length === 0 && !view.composing;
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
      // Only dim leading `# ` ATX markers on line 0 (pos === 0)
      if (token.startsWith("#") && from !== 0) {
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

  const customKeyBindings = [
    ...(options.saveOnModEnter
      ? [
          {
            key: "Mod-Enter",
            run: (view: EditorView) => {
              if (view.composing) {
                return false;
              }
              options.onSaveAndExit(view.state.doc.toString());
              return true;
            },
          },
        ]
      : []),
    {
      key: "Escape",
      run: (view: EditorView) => {
        if (view.composing) {
          return false;
        }
        options.onSaveAndExit(view.state.doc.toString());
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
      options.onCompositionEnd(view.state.doc.toString());
      return false;
    },
    keydown: (event, view) => {
      if (event.isComposing || event.keyCode === 229 || view.composing) {
        return false;
      }
      if (event.key === "Escape") {
        event.stopPropagation();
      }
      return false;
    },
  });

  const contentAttrs = EditorView.contentAttributes.of({
    "aria-label": options.ariaLabel,
    "aria-multiline": "true",
    role: "textbox",
    spellcheck: "false",
  });

  return [
    history(),
    keymap.of([...customKeyBindings, ...defaultKeymap, ...historyKeymap]),
    EditorView.lineWrapping,
    firstLineTitle,
    syntaxDim,
    updateListener,
    domHandlers,
    contentAttrs,
  ];
}

export function mountCm6Editor(options: Cm6MountOptions): Cm6MountedEditor {
  const extensions = buildUnifiedMarkdownExtensions({
    placeholder: options.placeholder,
    ariaLabel: options.ariaLabel,
    disableTab: options.disableTab,
    saveOnModEnter: options.saveOnModEnter,
    onDocChanged: options.onDocChanged,
    onCompositionEnd: options.onCompositionEnd,
    onSaveAndExit: options.onSaveAndExit,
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

  view.dom.classList.add("md-editor");

  if (options.autoFocus) {
    let targetPos: number | null = null;
    if (options.initialClickCoords) {
      targetPos = view.posAtCoords(options.initialClickCoords);
    }
    if (targetPos !== null) {
      view.dispatch({ selection: { anchor: targetPos } });
    } else {
      const firstLineEnd = view.state.doc.line(1).to;
      view.dispatch({ selection: { anchor: firstLineEnd } });
    }
    view.focus();
  }

  return {
    getDoc: () => view.state.doc.toString(),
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
    focus: () => {
      view.focus();
    },
    destroy: () => {
      view.destroy();
    },
  };
}
