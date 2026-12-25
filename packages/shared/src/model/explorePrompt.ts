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

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane D).
 * Safely fences untrusted external web content inside `<external_web_content>` tags.
 */
export function wrapExternalWebContentForPrompt(
  content: string,
  sourceUrl: string,
  title?: string,
): string {
  const safeSource = escapePromptControlTags(sourceUrl).replace(/"/g, "&quot;");
  const safeTitle =
    title !== undefined ? ` title="${escapePromptControlTags(title).replace(/"/g, "&quot;")}"` : "";
  const safeBody = escapePromptControlTags(content);
  return `<external_web_content source="${safeSource}"${safeTitle}>\n${safeBody}\n</external_web_content>`;
}
