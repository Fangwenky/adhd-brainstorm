import type {
  AgentExecutionMode,
  ExploreClarifySubmission,
  ExplorePhase,
  UserSteeringMessage,
} from "./agentTools.js";
import { escapePromptControlTags } from "./promptTags.js";

export interface ExploreAttachedSource {
  readonly title: string;
  readonly url?: string;
  readonly content: string;
}

export interface ExplorePromptContext {
  readonly mode: AgentExecutionMode;
  readonly phase?: ExplorePhase;
  readonly webSearchEnabled?: boolean;
  readonly clarificationAllowed?: boolean;
  readonly clarifySubmission?: ExploreClarifySubmission | null;
  readonly spatialSummary?: string | null;
  readonly attachedSources?: readonly ExploreAttachedSource[];
  readonly steeringMessages?: readonly UserSteeringMessage[];
  readonly languageHint?: string;
}

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane D).
 */
export function buildExploreSystemPrompt(_context?: ExplorePromptContext): string {
  return "";
}

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane D).
 */
export function buildToolCallingSystemPrompt(_context?: ExplorePromptContext): string {
  return "";
}

function escapePromptAttributeValue(value: string): string {
  let cleaned = "";
  let prevWasControl = false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      if (!prevWasControl) {
        cleaned += " ";
        prevWasControl = true;
      }
    } else {
      cleaned += value[i];
      prevWasControl = false;
    }
  }
  return cleaned
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane D).
 * Safely fences untrusted external web content inside `<external_web_content>` tags.
 */
export function wrapExternalWebContentForPrompt(
  content: string,
  sourceUrl: string,
  title?: string,
): string {
  const safeSource = escapePromptAttributeValue(sourceUrl);
  const safeTitle = title !== undefined ? ` title="${escapePromptAttributeValue(title)}"` : "";
  const safeBody = escapePromptControlTags(content);
  return `<external_web_content source="${safeSource}"${safeTitle}>\n${safeBody}\n</external_web_content>`;
}
