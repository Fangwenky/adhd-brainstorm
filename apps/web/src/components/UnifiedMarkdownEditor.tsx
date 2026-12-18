import {
  type ClipboardEvent,
  type MutableRefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Cm6AnchorSpan, Cm6MountedEditor, Cm6SelectionRange } from "./cm6EditorLoader.js";

export type { Cm6AnchorSpan } from "./cm6EditorLoader.js";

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

/**
 * Pure UTF-16 anchor offset remapping used when editing inside the fallback `<textarea>`
 * (e.g., before async CM6 resolves or in JSDOM tests), mirroring CM6 `ChangeSet.mapPos`.
 */
export function remapAnchorSpansOnTextEdit(
  prevDoc: string,
  nextDoc: string,
  spans: readonly Cm6AnchorSpan[],
): readonly Cm6AnchorSpan[] {
  if (spans.length === 0 || prevDoc === nextDoc) {
    return spans;
  }
  const minLen = Math.min(prevDoc.length, nextDoc.length);
  let prefix = 0;
  while (prefix < minLen && prevDoc.charCodeAt(prefix) === nextDoc.charCodeAt(prefix)) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    prevDoc.charCodeAt(prevDoc.length - 1 - suffix) ===
      nextDoc.charCodeAt(nextDoc.length - 1 - suffix)
  ) {
    suffix += 1;
  }
  const changeFrom = prefix;
  const changeTo = prevDoc.length - suffix;
  const insertedLen = nextDoc.length - prefix - suffix;
  const delta = insertedLen - (changeTo - changeFrom);

  const mapPos = (pos: number, assoc: 1 | -1): number => {
    if (pos < changeFrom) return pos;
    if (pos > changeTo) return pos + delta;
    if (pos === changeFrom && changeFrom === changeTo) {
      return assoc > 0 ? changeFrom + insertedLen : changeFrom;
    }
    if (pos === changeFrom) return changeFrom;
    if (pos === changeTo) return changeFrom + insertedLen;
    return assoc > 0 ? changeFrom + insertedLen : changeFrom;
  };

  const remapped: Cm6AnchorSpan[] = [];
  for (const span of spans) {
    const nextFrom = Math.max(0, Math.min(nextDoc.length, mapPos(span.from, 1)));
    const nextTo = Math.max(0, Math.min(nextDoc.length, mapPos(span.to, -1)));
    if (nextTo > nextFrom) {
      remapped.push({
        targetNodeId: span.targetNodeId,
        from: nextFrom,
        to: nextTo,
      });
    }
  }
  return remapped;
}

export interface UnifiedMarkdownEditorHandle {
  readonly getValue: () => string;
  readonly getMappedAnchors: () => readonly Cm6AnchorSpan[];
  readonly flush: () => string;
  readonly focus: () => void;
}

export interface UnifiedMarkdownEditorProps {
  readonly value: string;
  readonly onChange: (nextDoc: string, mappedAnchors?: readonly Cm6AnchorSpan[]) => void;
  readonly onSaveAndExit?: (finalDoc: string, mappedAnchors?: readonly Cm6AnchorSpan[]) => void;
  readonly onBlurDoc?: (
    finalDoc: string,
    mappedAnchors?: readonly Cm6AnchorSpan[],
    relatedTarget?: EventTarget | null,
  ) => void;
  readonly onAskAi?: (currentDoc: string) => void;
  readonly onFocusChange?: (focused: boolean) => void;
  readonly ariaLabel: string;
  readonly placeholder?: string;
  readonly variant?: "note" | "atlas" | "header" | "panel";
  readonly firstLineAsTitle?: boolean;
  readonly initialAnchorSpans?: readonly Cm6AnchorSpan[];
  readonly debounceMs?: number;
  readonly disableTab?: boolean;
  readonly saveOnModEnter?: boolean;
  readonly autoFocus?: boolean;
  readonly initialClickCoords?: { readonly x: number; readonly y: number } | null;
  readonly initialCaretOffset?: number | null;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly editorHandleRef?: MutableRefObject<UnifiedMarkdownEditorHandle | null>;
}

const DEFAULT_DEBOUNCE_MS = 300;

/**
 * Single-zone first-line H1 Markdown editor (Designer §3.2 & v0.4 §3.3 / §5.2):
 * - Lazily imports CodeMirror 6 (`@codemirror/state`, `@codemirror/view`, `@codemirror/commands`)
 *   ONLY when mounted in edit mode (never in the initial bundle).
 * - Renders a seamlessly matched `<textarea>` while the async CM6 chunk loads or in JSDOM.
 * - Obeys all anti-bug rules: single EditorView per edit session, external sync only when
 *   unfocused, 300ms debounced storage emission with immediate flush on blur/exit, strict CJK IME
 *   composition guard, top-priority `⌘J`/`Ctrl+J` binding, and live anchor offset remapping.
 */
export function UnifiedMarkdownEditor({
  value,
  onChange,
  onSaveAndExit,
  onBlurDoc,
  onAskAi,
  onFocusChange,
  ariaLabel,
  placeholder = "标题",
  variant = "note",
  firstLineAsTitle = true,
  initialAnchorSpans,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  disableTab = false,
  saveOnModEnter = true,
  autoFocus = true,
  initialClickCoords = null,
  initialCaretOffset = null,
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
  const latestAnchorsRef = useRef<readonly Cm6AnchorSpan[] | undefined>(initialAnchorSpans);
  const isFocusedRef = useRef(false);
  const isComposingRef = useRef(false);
  const pendingBlurAfterCompositionRef = useRef(false);
  const dirtyPendingRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const userInteractedTextareaRef = useRef(false);
  const swappingToCm6Ref = useRef(false);
  const suppressNextBlurDocRef = useRef(false);
  const wasTextareaFocusedRef = useRef(false);
  const pendingCm6SelectionRef = useRef<Cm6SelectionRange | null>(null);
  const deferredCm6ModuleRef = useRef<Cm6LoaderModule | null>(null);
  const isEffectMountedRef = useRef(false);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveAndExitRef = useRef(onSaveAndExit);
  onSaveAndExitRef.current = onSaveAndExit;
  const onBlurDocRef = useRef(onBlurDoc);
  onBlurDocRef.current = onBlurDoc;
  const onAskAiRef = useRef(onAskAi);
  onAskAiRef.current = onAskAi;
  const onFocusChangeRef = useRef(onFocusChange);
  onFocusChangeRef.current = onFocusChange;
  const debounceMsRef = useRef(debounceMs);
  debounceMsRef.current = debounceMs;
  const mountOptionsRef = useRef({
    placeholder,
    ariaLabel,
    disableTab,
    saveOnModEnter,
    firstLineAsTitle,
    initialAnchorSpans,
    initialClickCoords,
    initialCaretOffset,
    autoFocus,
  });
  mountOptionsRef.current = {
    placeholder,
    ariaLabel,
    disableTab,
    saveOnModEnter,
    firstLineAsTitle,
    initialAnchorSpans,
    initialClickCoords,
    initialCaretOffset,
    autoFocus,
  };

  const clearDebounceTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const hasAnchorTrackingRef = useRef(initialAnchorSpans !== undefined);
  hasAnchorTrackingRef.current = initialAnchorSpans !== undefined;

  const invokeChange = useCallback((doc: string, anchors?: readonly Cm6AnchorSpan[]) => {
    if (hasAnchorTrackingRef.current) {
      onChangeRef.current(doc, anchors);
    } else {
      onChangeRef.current(doc);
    }
  }, []);

  const invokeSaveAndExit = useCallback((doc: string, anchors?: readonly Cm6AnchorSpan[]) => {
    if (hasAnchorTrackingRef.current) {
      onSaveAndExitRef.current?.(doc, anchors);
    } else {
      onSaveAndExitRef.current?.(doc);
    }
  }, []);

  const invokeBlurDoc = useCallback(
    (doc: string, anchors?: readonly Cm6AnchorSpan[], relatedTarget?: EventTarget | null) => {
      if (hasAnchorTrackingRef.current) {
        onBlurDocRef.current?.(doc, anchors, relatedTarget);
      } else {
        onBlurDocRef.current?.(doc, undefined, relatedTarget);
      }
    },
    [],
  );

  const emitNow = useCallback(
    (doc: string, mappedAnchors?: readonly Cm6AnchorSpan[]) => {
      clearDebounceTimer();
      latestValueRef.current = doc;
      if (mappedAnchors !== undefined) {
        latestAnchorsRef.current = mappedAnchors;
      }
      if (dirtyPendingRef.current || doc !== lastEmittedRef.current) {
        dirtyPendingRef.current = false;
        lastEmittedRef.current = doc;
        invokeChange(doc, latestAnchorsRef.current);
      }
    },
    [clearDebounceTimer, invokeChange],
  );

  const scheduleEmit = useCallback(
    (doc: string, composing: boolean, mappedAnchors?: readonly Cm6AnchorSpan[]) => {
      latestValueRef.current = doc;
      if (mappedAnchors !== undefined) {
        latestAnchorsRef.current = mappedAnchors;
      }
      dirtyPendingRef.current = true;
      if (composing || isComposingRef.current) {
        clearDebounceTimer();
        return;
      }
      // P1-1: Immediately emit the first non-empty edit on a freshly created blank card
      // so fast pointerdown exits (<300ms) never see a stale empty card and delete it.
      if (lastEmittedRef.current.trim().length === 0 && doc.trim().length > 0) {
        emitNow(doc, latestAnchorsRef.current);
        return;
      }
      const delay = debounceMsRef.current;
      clearDebounceTimer();
      if (delay <= 0) {
        emitNow(doc, latestAnchorsRef.current);
        return;
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        if (isComposingRef.current || cm6Ref.current?.isComposing()) {
          return;
        }
        const liveAnchors = cm6Ref.current
          ? cm6Ref.current.getMappedAnchors()
          : latestAnchorsRef.current;
        emitNow(latestValueRef.current, liveAnchors);
      }, delay);
    },
    [clearDebounceTimer, emitNow],
  );

  const flushAndGetDoc = useCallback((): string => {
    const currentDoc = cm6Ref.current ? cm6Ref.current.getDoc() : latestValueRef.current;
    const currentAnchors = cm6Ref.current
      ? cm6Ref.current.getMappedAnchors()
      : latestAnchorsRef.current;
    emitNow(currentDoc, currentAnchors);
    return currentDoc;
  }, [emitNow]);

  const handleSaveAndExitInternal = useCallback(
    (explicitDoc?: string, explicitAnchors?: readonly Cm6AnchorSpan[]) => {
      const finalDoc =
        explicitDoc !== undefined
          ? explicitDoc
          : cm6Ref.current
            ? cm6Ref.current.getDoc()
            : latestValueRef.current;
      const finalAnchors =
        explicitAnchors !== undefined
          ? explicitAnchors
          : cm6Ref.current
            ? cm6Ref.current.getMappedAnchors()
            : latestAnchorsRef.current;
      suppressNextBlurDocRef.current = true;
      emitNow(finalDoc, finalAnchors);
      onFocusChangeRef.current?.(false);
      invokeSaveAndExit(finalDoc, finalAnchors);
    },
    [emitNow, invokeSaveAndExit],
  );

  useEffect(() => {
    if (!editorHandleRef) {
      return;
    }
    editorHandleRef.current = {
      getValue: () => (cm6Ref.current ? cm6Ref.current.getDoc() : latestValueRef.current),
      getMappedAnchors: () =>
        cm6Ref.current ? cm6Ref.current.getMappedAnchors() : (latestAnchorsRef.current ?? []),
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
        if (typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ block: "nearest" });
        }
        let caretPos: number;
        if (initialCaretOffset !== null && initialCaretOffset !== undefined) {
          caretPos = Math.max(0, Math.min(el.value.length, initialCaretOffset));
        } else if (!firstLineAsTitle) {
          caretPos = el.value.length;
        } else {
          const firstNl = el.value.indexOf("\n");
          caretPos = firstNl === -1 ? el.value.length : firstNl;
        }
        try {
          el.setSelectionRange(caretPos, caretPos);
        } catch {
          // Ignore selection range errors on detached nodes
        }
      }
    }
  }, [autoFocus, cm6Ready, disabled, firstLineAsTitle, initialCaretOffset]);

  const mountResolvedCm6 = useCallback(
    (mod: Cm6LoaderModule) => {
      if (!isEffectMountedRef.current || !hostRef.current || cm6Ref.current) {
        return;
      }
      const opts = mountOptionsRef.current;
      const ta = textareaRef.current;
      const currentDoc = ta ? ta.value : latestValueRef.current;
      latestValueRef.current = currentDoc;

      // Capture live textarea focus & selection BEFORE unmounting textarea (P0-2 & P1-2).
      const taFocused = Boolean(ta && document.activeElement === ta);
      wasTextareaFocusedRef.current = taFocused || isFocusedRef.current;
      if (ta && (userInteractedTextareaRef.current || dirtyPendingRef.current)) {
        const start = typeof ta.selectionStart === "number" ? ta.selectionStart : currentDoc.length;
        const end = typeof ta.selectionEnd === "number" ? ta.selectionEnd : start;
        pendingCm6SelectionRef.current = { anchor: start, head: end };
      } else {
        pendingCm6SelectionRef.current = null;
      }

      swappingToCm6Ref.current = true;
      const mounted = mod.mountCm6Editor({
        parent: hostRef.current,
        initialDoc: currentDoc,
        placeholder: opts.placeholder,
        ariaLabel: opts.ariaLabel,
        disableTab: opts.disableTab,
        saveOnModEnter: opts.saveOnModEnter,
        firstLineAsTitle: opts.firstLineAsTitle,
        initialAnchorSpans: latestAnchorsRef.current ?? opts.initialAnchorSpans,
        initialClickCoords: opts.initialClickCoords,
        initialCaretOffset: opts.initialCaretOffset,
        autoFocus: opts.autoFocus,
        // P0-2: Defer posAtCoords & focus() until useLayoutEffect AFTER hostRef is visible (NOT display:none).
        deferInitialFocus: true,
        onAnchorsChange: (mappedAnchors) => {
          latestAnchorsRef.current = mappedAnchors;
        },
        onDocChanged: (nextDoc, composing) => {
          isComposingRef.current = composing;
          scheduleEmit(nextDoc, composing, latestAnchorsRef.current);
        },
        onCompositionEnd: (doc) => {
          isComposingRef.current = false;
          latestValueRef.current = doc;
          if (
            pendingBlurAfterCompositionRef.current &&
            !isFocusedRef.current &&
            !cm6Ref.current?.isFocused()
          ) {
            pendingBlurAfterCompositionRef.current = false;
            emitNow(doc, latestAnchorsRef.current);
            invokeBlurDoc(doc, latestAnchorsRef.current);
            return;
          }
          scheduleEmit(doc, false, latestAnchorsRef.current);
        },
        onSaveAndExit: (doc) => {
          handleSaveAndExitInternal(doc, latestAnchorsRef.current);
        },
        onAskAi: onAskAiRef.current
          ? (doc) => {
              onAskAiRef.current?.(doc);
            }
          : undefined,
        onFocusChange: (focused) => {
          isFocusedRef.current = focused;
          onFocusChangeRef.current?.(focused);
          if (focused) {
            suppressNextBlurDocRef.current = false;
            pendingBlurAfterCompositionRef.current = false;
            return;
          }
          if (suppressNextBlurDocRef.current) {
            suppressNextBlurDocRef.current = false;
            return;
          }
          if (isComposingRef.current || cm6Ref.current?.isComposing()) {
            pendingBlurAfterCompositionRef.current = true;
            return;
          }
          const doc = cm6Ref.current ? cm6Ref.current.getDoc() : latestValueRef.current;
          const anchors = cm6Ref.current
            ? cm6Ref.current.getMappedAnchors()
            : latestAnchorsRef.current;
          emitNow(doc, anchors);
          invokeBlurDoc(
            doc,
            anchors,
            typeof document !== "undefined" ? document.activeElement : null,
          );
        },
      });
      cm6Ref.current = mounted;
      setCm6Ready(true);
    },
    [emitNow, handleSaveAndExitInternal, invokeBlurDoc, scheduleEmit],
  );

  // Rule 1: Mount CodeMirror 6 ONCE per edit session via dynamic import().
  useEffect(() => {
    if (disabled || !canMountCodeMirrorView()) {
      return;
    }
    let cancelled = false;
    isEffectMountedRef.current = true;
    deferredCm6ModuleRef.current = null;
    void loadCm6Module()
      .then((mod) => {
        if (cancelled || !hostRef.current) {
          return;
        }
        // P1-2: If user is mid-CJK IME composition in fallback <textarea>, defer swap until compositionend!
        if (isComposingRef.current) {
          deferredCm6ModuleRef.current = mod;
          return;
        }
        mountResolvedCm6(mod);
      })
      .catch(() => {
        // Keep seamless matched textarea fallback if dynamic import fails
      });

    return () => {
      cancelled = true;
      isEffectMountedRef.current = false;
      deferredCm6ModuleRef.current = null;
      swappingToCm6Ref.current = false;
      clearDebounceTimer();
      const pendingDoc = cm6Ref.current ? cm6Ref.current.getDoc() : latestValueRef.current;
      const pendingAnchors = cm6Ref.current
        ? cm6Ref.current.getMappedAnchors()
        : latestAnchorsRef.current;
      if (dirtyPendingRef.current && pendingDoc !== lastEmittedRef.current) {
        dirtyPendingRef.current = false;
        lastEmittedRef.current = pendingDoc;
        invokeChange(pendingDoc, pendingAnchors);
      }
      if (cm6Ref.current) {
        cm6Ref.current.destroy();
        cm6Ref.current = null;
      }
      setCm6Ready(false);
    };
  }, [clearDebounceTimer, disabled, invokeChange, mountResolvedCm6]);

  // P0-2: Run posAtCoords / selection handoff / view.focus() strictly AFTER cm6Ready commits
  // so hostRef is genuinely visible and laid out (NEVER display:none) with zero double-editor flicker.
  useLayoutEffect(() => {
    if (!cm6Ready || !cm6Ref.current) {
      return;
    }
    swappingToCm6Ref.current = false;
    const opts = mountOptionsRef.current;
    const selectionToRestore = pendingCm6SelectionRef.current;
    pendingCm6SelectionRef.current = null;
    const shouldFocus = opts.autoFocus || wasTextareaFocusedRef.current;
    wasTextareaFocusedRef.current = false;
    if (shouldFocus) {
      cm6Ref.current.positionAndFocus({
        selection: selectionToRestore,
        initialCaretOffset: selectionToRestore ? null : opts.initialCaretOffset,
        initialClickCoords: selectionToRestore ? null : opts.initialClickCoords,
      });
    }
  }, [cm6Ready]);

  // Flush any pending debounced fallback change on unmount as well
  useEffect(() => {
    return () => {
      clearDebounceTimer();
      if (dirtyPendingRef.current && latestValueRef.current !== lastEmittedRef.current) {
        dirtyPendingRef.current = false;
        lastEmittedRef.current = latestValueRef.current;
        invokeChange(latestValueRef.current, latestAnchorsRef.current);
      }
    };
  }, [clearDebounceTimer, invokeChange]);

  const handleFallbackPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!e.clipboardData) {
      return;
    }
    const plain = e.clipboardData.getData("text/plain");
    if (plain === undefined) {
      return;
    }
  };

  return (
    <div
      className={`unified-md-editor unified-md-editor--${variant} ${className}`.trim()}
      data-unified-md-editor={variant}
      data-cm6-ready={cm6Ready ? "true" : "false"}
      data-anchor-count={latestAnchorsRef.current?.length ?? 0}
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
          onPointerDown={() => {
            userInteractedTextareaRef.current = true;
          }}
          onFocus={() => {
            isFocusedRef.current = true;
            suppressNextBlurDocRef.current = false;
            pendingBlurAfterCompositionRef.current = false;
            onFocusChangeRef.current?.(true);
          }}
          onBlur={(e) => {
            if (swappingToCm6Ref.current) {
              return;
            }
            isFocusedRef.current = false;
            onFocusChangeRef.current?.(false);
            if (suppressNextBlurDocRef.current) {
              suppressNextBlurDocRef.current = false;
              return;
            }
            if (isComposingRef.current) {
              pendingBlurAfterCompositionRef.current = true;
              return;
            }
            emitNow(latestValueRef.current, latestAnchorsRef.current);
            invokeBlurDoc(latestValueRef.current, latestAnchorsRef.current, e.relatedTarget);
          }}
          onCompositionStart={() => {
            isComposingRef.current = true;
            userInteractedTextareaRef.current = true;
            clearDebounceTimer();
          }}
          onCompositionEnd={(e) => {
            isComposingRef.current = false;
            const prevDoc = latestValueRef.current;
            const next = e.currentTarget.value;
            if (latestAnchorsRef.current && latestAnchorsRef.current.length > 0) {
              latestAnchorsRef.current = remapAnchorSpansOnTextEdit(
                prevDoc,
                next,
                latestAnchorsRef.current,
              );
            }
            latestValueRef.current = next;
            setFallbackDraft(next);
            if (pendingBlurAfterCompositionRef.current && !isFocusedRef.current) {
              pendingBlurAfterCompositionRef.current = false;
              deferredCm6ModuleRef.current = null;
              emitNow(next, latestAnchorsRef.current);
              invokeBlurDoc(next, latestAnchorsRef.current);
              return;
            }
            scheduleEmit(next, false, latestAnchorsRef.current);
            const deferredMod = deferredCm6ModuleRef.current;
            if (deferredMod) {
              deferredCm6ModuleRef.current = null;
              mountResolvedCm6(deferredMod);
            }
          }}
          onPaste={handleFallbackPaste}
          onChange={(e) => {
            userInteractedTextareaRef.current = true;
            const prevDoc = latestValueRef.current;
            const next = e.target.value;
            if (latestAnchorsRef.current && latestAnchorsRef.current.length > 0) {
              latestAnchorsRef.current = remapAnchorSpansOnTextEdit(
                prevDoc,
                next,
                latestAnchorsRef.current,
              );
            }
            setFallbackDraft(next);
            const composingNow =
              isComposingRef.current ||
              Boolean((e.nativeEvent as InputEvent | undefined)?.isComposing);
            scheduleEmit(next, composingNow, latestAnchorsRef.current);
            resizeFallbackTextarea(e.currentTarget);
          }}
          onKeyDown={(e) => {
            userInteractedTextareaRef.current = true;
            if (isImeComposingKeyEvent(e) || isComposingRef.current) {
              return;
            }
            if (
              onAskAiRef.current &&
              (e.metaKey || e.ctrlKey) &&
              !e.altKey &&
              !e.shiftKey &&
              e.key.toLowerCase() === "j"
            ) {
              e.preventDefault();
              e.stopPropagation();
              if (!e.repeat) {
                onAskAiRef.current(latestValueRef.current);
              }
              return;
            }
            if (disableTab && e.key === "Tab") {
              e.preventDefault();
              return;
            }
            if (saveOnModEnter && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              e.stopPropagation();
              suppressNextBlurDocRef.current = true;
              handleSaveAndExitInternal(latestValueRef.current, latestAnchorsRef.current);
              e.currentTarget.blur();
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              suppressNextBlurDocRef.current = true;
              handleSaveAndExitInternal(latestValueRef.current, latestAnchorsRef.current);
              e.currentTarget.blur();
            }
          }}
        />
      ) : null}
    </div>
  );
}
