/**
 * Escapes Brainstorm & Explore prompt control XML tags (including tags with whitespace or
 * attributes, such as `</canvas_state >`, `<step_observation step="1">`, `< working_memory >`,
 * `</external_web_content>`) so untrusted canvas/history/web/user content can never break out
 * of prompt delimiter sections.
 */
export function escapePromptControlTags(text: string): string {
  return text.replace(
    /<(\s*(?:\/\s*)?)(working_memory|canvas_state|user_message|step_observation|external_web_content|attached_source|user_steering|spatial_layout|spatial_summary)(\b[^<>]*)>/gi,
    "&lt;$1$2$3&gt;",
  );
}
