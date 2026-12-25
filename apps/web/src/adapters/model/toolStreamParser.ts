/**
 * Linear O(n) streaming tool-argument helpers for live card growth,
 * incremental JSON array extraction, safe argument parsing, and
 * cross-provider `TOOLS_UNSUPPORTED` HTTP error detection.
 */

export const MAX_INCREMENTAL_ARRAY_ITEM_CHARS = 256 * 1024;
export const MAX_INCREMENTAL_ARRAY_KEY_CHARS = 4 * 1024;

const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const ANTHROPIC_BETA_HEADER_NOISE_PATTERN =
  /fine-grained-tool-streaming(?:-\d{4}-\d{2}-\d{2})?|anthropic[-_\s]?beta/gi;

const PARALLEL_TOOL_CALLS_NOISE_PATTERN = /\bparallel[_\s-]?tool[_\s-]?calls\b/i;

const WEB_SEARCH_TOOL_NOISE_PATTERN = /\bweb_search_20250305\b|\bweb[_\s-]?search\b/i;

const TOOL_HISTORY_OR_SUBSCHEMA_ERROR_PATTERN =
  /\btool_call_id\b|\btool_use_id\b|\binput_schema\b|\bmessages\s*\[\s*\d+\s*\]|\bmessages\.\d+\b|\bcontents\s*\[\s*\d+\s*\]|\bcontents\.\d+\b|\btools\s*\[\s*\d+\s*\]|\btools\.\d+\b|\bfunction[_\s-]?declarations\s*\[\s*\d+\s*\]|\bfunction[_\s-]?declarations\.\d+\b|\bparameters\.(?:properties|items|required)\b/i;

const TOOLS_CAPABILITY_KEYWORD_PATTERN =
  /\b(?:tools?|tool[_\s-]?call(?:ing|s)?|tool[_\s-]?use|tool[_\s-]?choice|function[_\s-]?call(?:ing|s)?|function[_\s-]?declarations?|tool[_\s-]?config)\b/i;

const TOOLS_CAPABILITY_UNSUPPORTED_REASON_PATTERN =
  /\b(?:not\s+support(?:ed)?|unsupported|does\s+not\s+support|doesn't\s+support|do\s+not\s+support|don't\s+support|not\s+enabled|disabled|no\s+endpoints?\s+found\s+that\s+support)\b/i;

const TOOLS_TOP_LEVEL_FIELD_PATTERN =
  /\b(?:tools|tool_choice|function_declarations|functionDeclarations|tool_config|toolConfig)\b/i;

const TOOLS_TOP_LEVEL_FIELD_REJECTED_REASON_PATTERN =
  /\b(?:unrecognized|unknown\s+(?:field|name|parameter|argument)|extra[_\s-]?forbidden|extra\s+inputs?\s+are\s+not\s+permitted|not\s+allowed|not\s+permitted|invalid\s+(?:parameter|field|argument))\b/i;

const MAX_TOKENS_NOISE_PATTERN =
  /\bmax[_\s-]?tokens\b|\bmax[_\s-]?completion[_\s-]?tokens\b|\bmax_output_tokens\b/i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Recursively strips `__proto__`, `constructor`, and `prototype` own keys from parsed JSON
 * objects and arrays so untrusted tool payloads cannot pollute object prototypes.
 */
export function stripPrototypePollutionKeys<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripPrototypePollutionKeys(item)) as unknown as T;
  }
  if (isPlainRecord(value)) {
    const clean: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        continue;
      }
      clean[key] = stripPrototypePollutionKeys(value[key]);
    }
    return clean as T;
  }
  return value;
}

function isWhitespaceChar(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function parseHex4(input: string, start: number): number | null {
  if (start + 4 > input.length) {
    return null;
  }
  let code = 0;
  for (let i = 0; i < 4; i += 1) {
    const ch = input.charCodeAt(start + i);
    let digit: number;
    if (ch >= 48 && ch <= 57) {
      digit = ch - 48;
    } else if (ch >= 65 && ch <= 70) {
      digit = ch - 55;
    } else if (ch >= 97 && ch <= 102) {
      digit = ch - 87;
    } else {
      return null;
    }
    code = (code << 4) | digit;
  }
  return code;
}

interface DecodedJsonStringResult {
  readonly value: string;
  readonly endIndex: number;
  readonly closed: boolean;
}

/**
 * Decodes a JSON string starting at the opening `"` index in O(k) time.
 * Safe on truncated streaming inputs: stops cleanly before an incomplete
 * trailing escape sequence (`\` or `\uXX`) instead of emitting corrupted text.
 */
function readPartialJsonString(input: string, openQuoteIndex: number): DecodedJsonStringResult {
  const len = input.length;
  let i = openQuoteIndex + 1;
  let out = "";

  while (i < len) {
    const ch = input[i];
    if (ch === '"') {
      return { value: out, endIndex: i + 1, closed: true };
    }
    if (ch === "\\") {
      if (i + 1 >= len) {
        // Incomplete escape at the tail of a streaming chunk; wait for next delta.
        return { value: out, endIndex: len, closed: false };
      }
      const next = input[i + 1];
      switch (next) {
        case '"':
          out += '"';
          i += 2;
          break;
        case "\\":
          out += "\\";
          i += 2;
          break;
        case "/":
          out += "/";
          i += 2;
          break;
        case "b":
          out += "\b";
          i += 2;
          break;
        case "f":
          out += "\f";
          i += 2;
          break;
        case "n":
          out += "\n";
          i += 2;
          break;
        case "r":
          out += "\r";
          i += 2;
          break;
        case "t":
          out += "\t";
          i += 2;
          break;
        case "u": {
          if (i + 6 > len) {
            // Incomplete \uXXXX escape at the tail of a streaming chunk.
            return { value: out, endIndex: len, closed: false };
          }
          const hex = parseHex4(input, i + 2);
          if (hex === null) {
            // Malformed unicode escape: skip sequence safely without throwing.
            i += 2;
            break;
          }
          // If this is a high surrogate (0xD800-0xDBFF), avoid emitting a lone unpaired
          // surrogate if the trailing low-surrogate escape is still streaming in.
          if (hex >= 0xd800 && hex <= 0xdbff) {
            const afterHigh = i + 6;
            if (afterHigh === len) {
              return { value: out, endIndex: len, closed: false };
            }
            if (input[afterHigh] === "\\") {
              if (afterHigh + 1 === len) {
                return { value: out, endIndex: len, closed: false };
              }
              if (input[afterHigh + 1] === "u" && afterHigh + 6 > len) {
                return { value: out, endIndex: len, closed: false };
              }
            }
          }
          out += String.fromCharCode(hex);
          i += 6;
          break;
        }
        default:
          out += next;
          i += 2;
          break;
      }
      continue;
    }
    out += ch;
    i += 1;
  }

  return { value: out, endIndex: len, closed: false };
}

/**
 * Skips a complete or truncated JSON value starting at `startIndex` in linear time.
 * Returns the index immediately after the value (or `input.length` if truncated).
 */
function skipJsonValue(input: string, startIndex: number): number {
  const len = input.length;
  let i = startIndex;
  while (i < len && isWhitespaceChar(input.charCodeAt(i))) {
    i += 1;
  }
  if (i >= len) {
    return len;
  }

  const first = input[i];
  if (first === '"') {
    return readPartialJsonString(input, i).endIndex;
  }

  if (first === "{" || first === "[") {
    let depth = 0;
    let inString = false;
    let escaped = false;
    while (i < len) {
      const ch = input[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
      } else if (ch === '"') {
        inString = true;
      } else if (ch === "{" || ch === "[") {
        depth += 1;
      } else if (ch === "}" || ch === "]") {
        depth -= 1;
        if (depth === 0) {
          return i + 1;
        }
      }
      i += 1;
    }
    return len;
  }

  // Primitive literal (number, boolean, null)
  while (i < len) {
    const ch = input[i];
    if (ch === "," || ch === "}" || ch === "]" || isWhitespaceChar(input.charCodeAt(i))) {
      return i;
    }
    i += 1;
  }
  return len;
}

/**
 * Extracts a top-level string field from an in-progress (partial or complete) JSON object string
 * in strict linear O(n) time without calling `JSON.parse()`.
 *
 * - Safely decodes JSON escapes (`\"`, `\\`, `\n`, `\uXXXX`, surrogate pairs) and ignores
 *   incomplete trailing escape sequences while streaming.
 * - Ignores identically named keys inside nested objects, arrays, or earlier string values.
 * - Returns `null` if the field has not started yet or its value is not a JSON string.
 */
export function extractPartialStringField(partialJson: string, fieldName: string): string | null {
  if (fieldName.length === 0 || partialJson.length === 0) {
    return null;
  }

  const len = partialJson.length;
  let i = 0;
  while (i < len && isWhitespaceChar(partialJson.charCodeAt(i))) {
    i += 1;
  }
  if (i >= len || partialJson[i] !== "{") {
    return null;
  }
  i += 1;

  while (i < len) {
    while (i < len && isWhitespaceChar(partialJson.charCodeAt(i))) {
      i += 1;
    }
    if (i >= len || partialJson[i] === "}") {
      return null;
    }
    if (partialJson[i] === ",") {
      i += 1;
      continue;
    }
    if (partialJson[i] !== '"') {
      return null;
    }

    const key = readPartialJsonString(partialJson, i);
    i = key.endIndex;
    if (!key.closed) {
      return null;
    }

    while (i < len && isWhitespaceChar(partialJson.charCodeAt(i))) {
      i += 1;
    }
    if (i >= len || partialJson[i] !== ":") {
      return null;
    }
    i += 1;

    while (i < len && isWhitespaceChar(partialJson.charCodeAt(i))) {
      i += 1;
    }
    if (i >= len) {
      return null;
    }

    if (key.value === fieldName) {
      if (partialJson[i] !== '"') {
        return null;
      }
      return readPartialJsonString(partialJson, i).value;
    }

    i = skipJsonValue(partialJson, i);
  }

  return null;
}

export interface IncrementalJsonArrayExtractorOptions {
  /**
   * Optional top-level object property name containing the target array
   * (e.g. `"nodes"` for `{"nodes": [{...}, {...}]}`).
   * When omitted, extracts from a root `[...]` array or auto-detects the first
   * top-level array containing JSON object elements.
   */
  readonly arrayField?: string;
}

export interface IncrementalJsonArrayExtractor<
  T extends Record<string, unknown> = Record<string, unknown>,
> {
  /** Feeds the next streaming JSON fragment and immediately returns any newly completed objects. */
  push(delta: string): T[];
  /** Resets the internal parser state so the extractor can be reused. */
  reset(): void;
  /** Total number of complete JSON object items emitted so far. */
  getCompletedCount(): number;
  /** Whether the target array's closing `]` has been observed. */
  isArrayClosed(): boolean;
}

type ExtractorState =
  | "start"
  | "seek_key"
  | "read_key"
  | "seek_colon"
  | "seek_value"
  | "skip_value"
  | "in_array"
  | "in_item"
  | "done";

/**
 * Creates a linear O(n) streaming state machine that extracts each complete JSON object element
 * from a streaming array argument the instant its closing `}` arrives — never waiting for the
 * enclosing array `]` or tool call stream to finish.
 */
export function createIncrementalJsonArrayExtractor<
  T extends Record<string, unknown> = Record<string, unknown>,
>(options: IncrementalJsonArrayExtractorOptions = {}): IncrementalJsonArrayExtractor<T> {
  const targetField =
    typeof options.arrayField === "string" && options.arrayField.length > 0
      ? options.arrayField
      : null;

  let state: ExtractorState = "start";
  let startedFromRootArray = false;
  let completedCount = 0;
  let arrayClosed = false;

  // Key capture state when seeking a top-level property inside a root object
  let keyRaw = "";
  let keyEscaped = false;
  let keyOverflowed = false;
  let matchedTargetKey = false;

  // Value skipping state (for non-matching top-level properties or non-object array entries)
  let skipDepth = 0;
  let skipInString = false;
  let skipEscaped = false;
  let skipReturnState: "seek_key" | "in_array" = "seek_key";

  // Active array element capture state
  let itemBuffer = "";
  let itemOverflowed = false;
  let itemBraceDepth = 0;
  let itemInString = false;
  let itemEscaped = false;
  let yieldedInCurrentArray = 0;

  const reset = (): void => {
    state = "start";
    startedFromRootArray = false;
    completedCount = 0;
    arrayClosed = false;
    keyRaw = "";
    keyEscaped = false;
    keyOverflowed = false;
    matchedTargetKey = false;
    skipDepth = 0;
    skipInString = false;
    skipEscaped = false;
    skipReturnState = "seek_key";
    itemBuffer = "";
    itemOverflowed = false;
    itemBraceDepth = 0;
    itemInString = false;
    itemEscaped = false;
    yieldedInCurrentArray = 0;
  };

  const decodeCapturedKey = (rawQuotedKey: string): string => {
    try {
      const parsed: unknown = JSON.parse(rawQuotedKey);
      return typeof parsed === "string" ? parsed : "";
    } catch {
      return rawQuotedKey.slice(1, -1);
    }
  };

  const push = (delta: string): T[] => {
    if (delta.length === 0 || state === "done") {
      return [];
    }

    const emitted: T[] = [];
    for (let i = 0; i < delta.length; i += 1) {
      const ch = delta[i] as string;
      const code = delta.charCodeAt(i);

      if (state === "done") {
        break;
      }

      switch (state) {
        case "start": {
          if (isWhitespaceChar(code)) {
            break;
          }
          if (ch === "[") {
            if (targetField === null) {
              startedFromRootArray = true;
              state = "in_array";
              yieldedInCurrentArray = 0;
            } else {
              state = "done";
            }
          } else if (ch === "{") {
            state = "seek_key";
          } else {
            state = "done";
          }
          break;
        }

        case "seek_key": {
          if (isWhitespaceChar(code) || ch === ",") {
            break;
          }
          if (ch === "}") {
            state = "done";
            break;
          }
          if (ch === '"') {
            keyRaw = '"';
            keyEscaped = false;
            keyOverflowed = false;
            state = "read_key";
          }
          break;
        }

        case "read_key": {
          if (!keyOverflowed) {
            if (keyRaw.length < MAX_INCREMENTAL_ARRAY_KEY_CHARS) {
              keyRaw += ch;
            } else {
              keyOverflowed = true;
              keyRaw = "";
            }
          }
          if (keyEscaped) {
            keyEscaped = false;
          } else if (ch === "\\") {
            keyEscaped = true;
          } else if (ch === '"') {
            if (keyOverflowed) {
              matchedTargetKey = false;
            } else {
              const decodedKey = decodeCapturedKey(keyRaw);
              matchedTargetKey = targetField === null || decodedKey === targetField;
            }
            keyRaw = "";
            keyOverflowed = false;
            state = "seek_colon";
          }
          break;
        }

        case "seek_colon": {
          if (isWhitespaceChar(code)) {
            break;
          }
          if (ch === ":") {
            state = "seek_value";
          }
          break;
        }

        case "seek_value": {
          if (isWhitespaceChar(code)) {
            break;
          }
          if (ch === "[" && matchedTargetKey) {
            state = "in_array";
            yieldedInCurrentArray = 0;
            break;
          }
          // Skip this non-matching or non-array property value.
          skipReturnState = "seek_key";
          if (ch === "{") {
            skipDepth = 1;
            skipInString = false;
            skipEscaped = false;
            state = "skip_value";
          } else if (ch === "[") {
            skipDepth = 1;
            skipInString = false;
            skipEscaped = false;
            state = "skip_value";
          } else if (ch === '"') {
            skipDepth = 0;
            skipInString = true;
            skipEscaped = false;
            state = "skip_value";
          } else {
            skipDepth = 0;
            skipInString = false;
            skipEscaped = false;
            state = "skip_value";
          }
          break;
        }

        case "skip_value": {
          if (skipInString) {
            if (skipEscaped) {
              skipEscaped = false;
            } else if (ch === "\\") {
              skipEscaped = true;
            } else if (ch === '"') {
              skipInString = false;
              if (skipDepth === 0) {
                state = skipReturnState;
              }
            }
            break;
          }

          if (skipDepth > 0) {
            if (ch === '"') {
              skipInString = true;
              skipEscaped = false;
            } else if (ch === "{" || ch === "[") {
              skipDepth += 1;
            } else if (ch === "}" || ch === "]") {
              skipDepth -= 1;
              if (skipDepth === 0) {
                state = skipReturnState;
              }
            }
            break;
          }

          // Skipping a primitive literal until delimiter
          if (ch === "," || ch === "}" || ch === "]") {
            if (skipReturnState === "seek_key") {
              state = ch === "}" ? "done" : "seek_key";
            } else {
              if (ch === "]") {
                if (startedFromRootArray || targetField !== null || yieldedInCurrentArray > 0) {
                  arrayClosed = true;
                  state = "done";
                } else {
                  state = "seek_key";
                }
              } else {
                state = "in_array";
              }
            }
          } else if (isWhitespaceChar(code)) {
            state = skipReturnState;
          }
          break;
        }

        case "in_array": {
          if (isWhitespaceChar(code) || ch === ",") {
            break;
          }
          if (ch === "]") {
            if (startedFromRootArray || targetField !== null || yieldedInCurrentArray > 0) {
              arrayClosed = true;
              state = "done";
            } else {
              // In auto-detect mode, an empty or non-object array (e.g. `"tags": ["a"]`)
              // allows continuing to scan subsequent top-level properties for an object array.
              state = "seek_key";
            }
            break;
          }
          if (ch === "{") {
            itemBuffer = "{";
            itemOverflowed = false;
            itemBraceDepth = 1;
            itemInString = false;
            itemEscaped = false;
            state = "in_item";
            break;
          }
          // Skip non-object element inside array (e.g. string/number/nested array)
          skipReturnState = "in_array";
          if (ch === "[") {
            skipDepth = 1;
            skipInString = false;
            skipEscaped = false;
            state = "skip_value";
          } else if (ch === '"') {
            skipDepth = 0;
            skipInString = true;
            skipEscaped = false;
            state = "skip_value";
          } else {
            skipDepth = 0;
            skipInString = false;
            skipEscaped = false;
            state = "skip_value";
          }
          break;
        }

        case "in_item": {
          if (!itemOverflowed) {
            if (itemBuffer.length < MAX_INCREMENTAL_ARRAY_ITEM_CHARS) {
              itemBuffer += ch;
            } else {
              itemOverflowed = true;
              itemBuffer = "";
            }
          }
          if (itemInString) {
            if (itemEscaped) {
              itemEscaped = false;
            } else if (ch === "\\") {
              itemEscaped = true;
            } else if (ch === '"') {
              itemInString = false;
            }
            break;
          }
          if (ch === '"') {
            itemInString = true;
            itemEscaped = false;
          } else if (ch === "{") {
            itemBraceDepth += 1;
          } else if (ch === "}") {
            itemBraceDepth -= 1;
            if (itemBraceDepth === 0) {
              const rawItem = itemBuffer;
              const wasOverflowed = itemOverflowed;
              itemBuffer = "";
              itemOverflowed = false;
              state = "in_array";
              if (!wasOverflowed) {
                try {
                  const parsed: unknown = JSON.parse(rawItem);
                  if (isPlainRecord(parsed)) {
                    const sanitized = stripPrototypePollutionKeys(parsed);
                    completedCount += 1;
                    yieldedInCurrentArray += 1;
                    emitted.push(sanitized as T);
                  }
                } catch {
                  // Tolerate malformed element without throwing or wedging the stream.
                }
              }
            }
          }
          break;
        }
      }
    }

    return emitted;
  };

  return {
    push,
    reset,
    getCompletedCount: () => completedCount,
    isArrayClosed: () => arrayClosed,
  };
}

export type SafeParseToolArgumentsResult =
  | {
      readonly ok: true;
      readonly value: Readonly<Record<string, unknown>>;
      readonly normalizedJson: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly rawJson: string;
    };

/**
 * Safely parses raw tool call argument JSON into a plain object without ever throwing.
 * Empty/whitespace strings (emitted by some providers for zero-argument tools) normalize to `{}`.
 */
export function safeParseToolArguments(rawJson: string): SafeParseToolArgumentsResult {
  const trimmed = rawJson.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: {}, normalizedJson: "{}" };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isPlainRecord(parsed)) {
      return {
        ok: false,
        error: "Tool call arguments must decode to a JSON object.",
        rawJson,
      };
    }
    const sanitized = stripPrototypePollutionKeys(parsed);
    return {
      ok: true,
      value: sanitized,
      normalizedJson: JSON.stringify(sanitized),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid tool call arguments JSON.",
      rawJson,
    };
  }
}

/**
 * Returns `true` when an upstream error message explicitly indicates the provider/model
 * does not support native `tools` / function calling / `tool_choice` or rejects top-level
 * tool fields (`tools`, `tool_choice`, `function_declarations`, `tool_config`).
 *
 * Excludes Anthropic beta-header errors (`fine-grained-tool-streaming-2025-05-14`),
 * `max_tokens` limit errors, single-field `parallel_tool_calls` / `web_search` errors,
 * and message-history / sub-schema validation errors (`tool_call_id`, `tool_use_id`,
 * `tools[0]...`, `function_declarations[0]...`, `messages[N]...`) to avoid false downgrades.
 */
export function isToolsUnsupportedErrorMessage(message: string): boolean {
  if (message.trim().length === 0) {
    return false;
  }
  if (
    MAX_TOKENS_NOISE_PATTERN.test(message) ||
    PARALLEL_TOOL_CALLS_NOISE_PATTERN.test(message) ||
    WEB_SEARCH_TOOL_NOISE_PATTERN.test(message) ||
    TOOL_HISTORY_OR_SUBSCHEMA_ERROR_PATTERN.test(message)
  ) {
    return false;
  }
  const stripped = message.replace(ANTHROPIC_BETA_HEADER_NOISE_PATTERN, " ");
  if (
    TOOLS_CAPABILITY_KEYWORD_PATTERN.test(stripped) &&
    TOOLS_CAPABILITY_UNSUPPORTED_REASON_PATTERN.test(stripped)
  ) {
    return true;
  }
  return (
    TOOLS_TOP_LEVEL_FIELD_PATTERN.test(stripped) &&
    TOOLS_TOP_LEVEL_FIELD_REJECTED_REASON_PATTERN.test(stripped)
  );
}

/**
 * Returns `true` for HTTP 400/422 responses whose error body explicitly states that
 * `tools` / function calling / `tool_choice` is unsupported by the upstream model.
 */
export function isToolsUnsupportedHttpError(
  httpStatus: number | undefined,
  message: string,
): boolean {
  return (httpStatus === 400 || httpStatus === 422) && isToolsUnsupportedErrorMessage(message);
}
