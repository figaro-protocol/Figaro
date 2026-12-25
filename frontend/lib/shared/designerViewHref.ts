/**
 * The read-only view's route for the process design `slug`: the one spelling of
 * `/processes/designer/view?slug=`, beside `designerEditHref` for the editor's.
 *
 * `flag` names the one extra parameter a caller sets: `intent=publish` opens the
 * publish review, `just-published=1` marks the view opened from a publish receipt.
 */
export function designerViewHref(slug: string, flag?: "intent=publish" | "just-published=1"): string {
    const href = `/processes/designer/view?slug=${encodeURIComponent(slug)}`;
    return flag ? `${href}&${flag}` : href;
}
