/**
 * The class list of a link set inside a sentence of body text: the heading
 * ink at medium weight, underlined on hover. The one declaration; a page or a
 * component passes it as the link's `className`.
 */
export const PROSE_LINK = "text-ink-heading font-medium hover:underline";

/** The underlined link in the heading ink: an act or a page a line of a panel
 *  sends the reader to. */
export const HEADING_LINK = "underline text-ink-heading hover:text-ink-body";

/** The underlined link of a sentence: the primary ink, the body ink on hover. */
export const BODY_LINK = "underline text-ink-primary hover:text-ink-body";
