import {
  type ClipboardEvent,
  type MutableRefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Cm6MountedEditor } from "./cm6EditorLoader.js";

type Cm6LoaderModule = typeof import("./cm6EditorLoader.js");

let cachedCm6LoaderPromise: Promise<Cm6LoaderModule> | null = null;

function loadCm6Module(): Promise<Cm6LoaderModule> {
  if (!cachedCm6LoaderPromise) {
    cachedCm6LoaderPromise = import("./cm6EditorLoader.js");
  }
  return cachedCm6LoaderPromise;
}

function canMountCodeMirrorView(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  if (typeof Range === "undefined" || typeof Range.prototype.getClientRects !== "function") {
    return false;
  }
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) {
    return false;
  }
  return true;
}

function isImeComposingKeyEvent(e: {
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

export interface UnifiedMarkdownEditorHandle {
  readonly getValue: () => string;
  readonly flush: () => string;
  readonly focus: () => void;
}

export interface UnifiedMarkdownEditorProps {
  readonly value: string;
  readonly onChange: (nextDoc: string) => void;
  readonly onSaveAndExit?: (finalDoc: string) => void;
  readonly onBlurDoc?: (finalDoc: string) => void;
  readonly onFocusChange?: (focused: boolean) => void;
  readonly ariaLabel: string;
  readonly placeholder?: string;
  readonly variant?: "note" | "atlas" | "header";
  readonly debounceMs?: number;
  readonly disableTab?: boolean;
  readonly saveOnModEnter?: boolean;
  readonly autoFocus?: boolean;
  readonly initialClickCoords?: { readonly x: number; readonly y: number } | null;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly editorHandleRef?: MutableRefObject<UnifiedMarkdownEditorHandle | null>;
}

const DEFAULT_DEBOUNCE_MS = 300;

/**
 * Single-zone first-line H1 Markdown editor (Designer §3.2):
 * - Lazily imports CodeMirror 6 (`@codemirror/state`, `@codemirror/view`, `@codemirror/commands`)
 *   ONLY when mounted in edit mode (never in the initial bundle).
 * - Renders a seamlessly matched `<textarea>` while the async CM6 chunk loads or in JSDOM.
 * - Obeys all 7 anti-bug rules: single EditorView per edit session, external sync only when
 *   unfocused, 300ms debounced storage emission with immediate flush on blur/exit, strict CJK IME
 *   composition guard, plain-text paste, and double-click caret placement via `posAtCoords`.
 */
export function UnifiedMarkdownEditor({
  value,
  onChange,
  onSaveAndExit,
  onBlurDoc,
  onFocusChange,
  ariaLabel,
  placeholder = "标题",
  variant = "note",
  debounceMs = DEFAULT_DEBOUNCE_MS,
  disableTab = false,
  saveOnModEnter = true,
  autoFocus = true,
  initialClickCoords = null,
  className = "",
  disabled = false,
  editorHandleRef,
}: UnifiedMarkdownEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const cm6Ref = useRef<Cm6MountedEditor | null>(null);
  const [cm6Ready, setCm6Ready] = useState(false);
  const [fallbackDraft, setFallbackDraft] = useState(value);

  const latestValueRef = useRef(value);
  const lastEmittedRef = useRef(value);
  const isFocusedRef = useRef(false);
  const isComposingRef = useRef(false);
  const dirtyPendingRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveAndExitRef = useRef(onSaveAndExit);
  onSaveAndExitRef.current = onSaveAndExit;
  const onBlurDocRef = useRef(onBlurDoc);
  onBlurDocRef.current = onBlurDoc;
  const onFocusChangeRef = useRef(onFocusChange);
  onFocusChangeRef.current = onFocusChange;
  const debounceMsRef = useRef(debounceMs);
  debounceMsRef.current = debounceMs;
  const mountOptionsRef = useRef({
    placeholder,
    ariaLabel,
    disableTab,
    saveOnModEnter,
    initialClickCoords,
    autoFocus,
  });
  mountOptionsRef.current = {
    placeholder,
    ariaLabel,
    disableTab,
    saveOnModEnter,
    initialClickCoords,
    autoFocus,
  };

  const clearDebounceTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const emitNow = useCallback(
    (doc: string) => {
      clearDebounceTimer();
      latestValueRef.current = doc;
      if (dirtyPendingRef.current || doc !== lastEmittedRef.current) {
        dirtyPendingRef.current = false;
        lastEmittedRef.current = doc;
        onChangeRef.current(doc);
      }
    },
    [clearDebounceTimer],
  );

  const scheduleEmit = useCallback(
    (doc: string, composing: boolean) => {
      latestValueRef.current = doc;
      dirtyPendingRef.current = true;
      if (composing || isComposingRef.current) {
        clearDebounceTimer();
        return;
      }
      const delay = debounceMsRef.current;
      clearDebounceTimer();
      if (delay <= 0) {
        emitNow(doc);
        return;
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        if (isComposingRef.current || cm6Ref.current?.isComposing()) {
          return;
        }
        emitNow(latestValueRef.current);
      }, delay);
    },
    [clearDebounceTimer, emitNow],
  );

  const flushAndGetDoc = useCallback((): string => {
    const currentDoc = cm6Ref.current ? cm6Ref.current.getDoc() : latestValueRef.current;
    emitNow(currentDoc);
    return currentDoc;
  }, [emitNow]);

  const handleSaveAndExitInternal = useCallback(
    (explicitDoc?: string) => {
      const finalDoc =
        explicitDoc !== undefined
          ? explicitDoc
          : cm6Ref.current
            ? cm6Ref.current.getDoc()
            : latestValueRef.current;
      emitNow(finalDoc);
      onFocusChangeRef.current?.(false);
      onSaveAndExitRef.current?.(finalDoc);
    },
    [emitNow],
  );

  useEffect(() => {
    if (!editorHandleRef) {
      return;
    }
    editorHandleRef.current = {
      getValue: () => (cm6Ref.current ? cm6Ref.current.getDoc() : latestValueRef.current),
      flush: flushAndGetDoc,
      focus: () => {
        if (cm6Ref.current) {
          cm6Ref.current.focus();
        } else {
          textareaRef.current?.focus();
        }
      },
    };
    return () => {
      editorHandleRef.current = null;
    };
  }, [editorHandleRef, flushAndGetDoc]);

  // Rule 2: Apply external sync updates ONLY when editor is NOT focused and NOT composing.
  useEffect(() => {
    if (value === lastEmittedRef.current) {
      return;
    }
    if (isFocusedRef.current || isComposingRef.current || cm6Ref.current?.isFocused()) {
      return;
    }
    latestValueRef.current = value;
    lastEmittedRef.current = value;
    dirtyPendingRef.current = false;
    if (cm6Ref.current) {
      cm6Ref.current.setExternalDoc(value);
    } else {
      setFallbackDraft(value);
    }
  }, [value]);

  // Resize fallback textarea height only on content changes (never in RAF/drag/wheel paths).
  const resizeFallbackTextarea = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) {
      el.style.height = `${el.scrollHeight}px`;
    }
  }, []);

  useEffect(() => {
    if (!cm6Ready) {
      resizeFallbackTextarea(textareaRef.current);
    }
  }, [cm6Ready, resizeFallbackTextarea]);

  useEffect(() => {
    if (!cm6Ready && autoFocus && !disabled) {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        const firstNl = el.value.indexOf("\n");
        const caretPos = firstNl === -1 ? el.value.length : firstNl;
        try {
          el.setSelectionRange(caretPos, caretPos);
        } catch {
          // Ignore selection range errors on detached nodes
        }
      }
    }
  }, [autoFocus, cm6Ready, disabled]);

  // Rule 1: Mount CodeMirror 6 ONCE per edit session via dynamic import().
  useEffect(() => {
    if (disabled || !canMountCodeMirrorView()) {
      return;
    }
    let cancelled = false;
    const opts = mountOptionsRef.current;
    void loadCm6Module()
      .then((mod) => {
        if (cancelled || !hostRef.current) {
          return;
        }
        const initialDoc = latestValueRef.current;
        const mounted = mod.mountCm6Editor({
          parent: hostRef.current,
          initialDoc,
          placeholder: opts.placeholder,
          ariaLabel: opts.ariaLabel,
          disableTab: opts.disableTab,
          saveOnModEnter: opts.saveOnModEnter,
          initialClickCoords: opts.initialClickCoords,
          autoFocus: opts.autoFocus,
          onDocChanged: (nextDoc, composing) => {
            isComposingRef.current = composing;
            scheduleEmit(nextDoc, composing);
          },
          onCompositionEnd: (doc) => {
            isComposingRef.current = false;
            scheduleEmit(doc, false);
          },
          onSaveAndExit: (doc) => {
            handleSaveAndExitInternal(doc);
          },
          onFocusChange: (focused) => {
            isFocusedRef.current = focused;
            onFocusChangeRef.current?.(focused);
            if (!focused && !isComposingRef.current) {
              const currentDoc = cm6Ref.current ? cm6Ref.current.getDoc() : latestValueRef.current;
              emitNow(currentDoc);
              onBlurDocRef.current?.(currentDoc);
            }
          },
        });
        cm6Ref.current = mounted;
        setCm6Ready(true);
      })
      .catch(() => {
        // Keep seamless matched textarea fallback if dynamic import fails
      });

    return () => {
      cancelled = true;
      clearDebounceTimer();
      const pendingDoc = cm6Ref.current ? cm6Ref.current.getDoc() : latestValueRef.current;
      if (dirtyPendingRef.current && pendingDoc !== lastEmittedRef.current) {
        dirtyPendingRef.current = false;
        lastEmittedRef.current = pendingDoc;
        onChangeRef.current(pendingDoc);
      }
      if (cm6Ref.current) {
        cm6Ref.current.destroy();
        cm6Ref.current = null;
      }
      setCm6Ready(false);
    };
  }, [clearDebounceTimer, disabled, emitNow, handleSaveAndExitInternal, scheduleEmit]);

  // Flush any pending debounced fallback change on unmount as well
  useEffect(() => {
    return () => {
      clearDebounceTimer();
      if (dirtyPendingRef.current && latestValueRef.current !== lastEmittedRef.current) {
        dirtyPendingRef.current = false;
        lastEmittedRef.current = latestValueRef.current;
        onChangeRef.current(latestValueRef.current);
      }
    };
  }, [clearDebounceTimer]);

  const handleFallbackPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!e.clipboardData) {
      return;
    }
    const plain = e.clipboardData.getData("text/plain");
    if (plain === undefined) {
      return;
    }
    // Native textarea already pastes text/plain only; keep default undo stack intact.
  };

  return (
    <div
      className={`unified-md-editor unified-md-editor--${variant} ${className}`.trim()}
      data-unified-md-editor={variant}
      data-cm6-ready={cm6Ready ? "true" : "false"}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        ref={hostRef}
        className="unified-md-editor__cm-host"
        style={cm6Ready ? undefined : { display: "none" }}
      />
      {!cm6Ready ? (
        <textarea
          ref={textareaRef}
          className={`md-editor__fallback md-editor__fallback--${variant}`}
          aria-label={ariaLabel}
          placeholder={placeholder}
          value={fallbackDraft}
          disabled={disabled}
          rows={1}
          spellCheck={false}
          onDoubleClick={(e) => e.stopPropagation()}
          onFocus={() => {
            isFocusedRef.current = true;
            onFocusChangeRef.current?.(true);
          }}
          onBlur={() => {
            isFocusedRef.current = false;
            onFocusChangeRef.current?.(false);
            if (!isComposingRef.current) {
              emitNow(latestValueRef.current);
              onBlurDocRef.current?.(latestValueRef.current);
            }
          }}
          onCompositionStart={() => {
            isComposingRef.current = true;
            clearDebounceTimer();
          }}
          onCompositionEnd={(e) => {
            isComposingRef.current = false;
            const next = e.currentTarget.value;
            setFallbackDraft(next);
            scheduleEmit(next, false);
          }}
          onPaste={handleFallbackPaste}
          onChange={(e) => {
            const next = e.target.value;
            setFallbackDraft(next);
            const composingNow =
              isComposingRef.current ||
              Boolean((e.nativeEvent as InputEvent | undefined)?.isComposing);
            scheduleEmit(next, composingNow);
            resizeFallbackTextarea(e.currentTarget);
          }}
          onKeyDown={(e) => {
            if (isImeComposingKeyEvent(e) || isComposingRef.current) {
              return;
            }
            if (disableTab && e.key === "Tab") {
              e.preventDefault();
              return;
            }
            if (saveOnModEnter && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              e.stopPropagation();
              handleSaveAndExitInternal(latestValueRef.current);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              e.currentTarget.blur();
              handleSaveAndExitInternal(latestValueRef.current);
            }
          }}
        />
      ) : null}
    </div>
  );
}
