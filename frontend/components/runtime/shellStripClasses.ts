/**
 * The class strings of the strips the shell draws above a page.
 *
 * The warning strip is an opaque `bg-canvas`, never a `bg-warning/N` tint: a
 * strip may be `fixed`, and a translucent fill would composite over whatever
 * scrolls beneath it. The status is carried by the ocher rule and the `-fg`
 * text channel, both measured against canvas
 * (`lib/shared/designTokenValues.ts`). Each strip adds its own position and
 * inner layout.
 */
export const WARNING_STRIP_CLASS = "bg-canvas border-y border-warning text-warning-fg text-sm py-2";

/** The quiet one-line note under the header (the chain shown, the deployments listed). */
export const SHELL_NOTE_CLASS = "border-b border-default bg-subtle px-4 py-1 text-center text-xs text-ink-muted";
