/** What was thrown, as text: an error's message, or the value itself. The one
 *  wording of a failure for every tool of the runtime. */
export const errorText = (thrown) => (thrown instanceof Error ? thrown.message : String(thrown));
