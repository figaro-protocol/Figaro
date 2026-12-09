/**
 * fieldPublication — whether a format input may publish what a party fills.
 *
 * A clause spec marks each content field public or private (`disposition`,
 * `docs/DATA_LAYER.md`). A private value never reaches a public place: only
 * its fingerprint does, and its content stays with its party. The decision
 * reads the dispositions alone, never a clause id, a field name or an
 * article. Absent means public, the published format's default
 * (`sdk/src/clauses/clause-spec.schema.json`). Any value other than
 * "public" or absent is withheld, so a disposition this code cannot read
 * publishes nothing.
 */
import type { FieldDisposition } from "@figaro-protocol/sdk/clauses";
import type { FieldFormatInputProps } from "@/components/runtime/fieldFormatInputs";

/** True unless the disposition is "public" or absent. */
export function dispositionWithholds(disposition: FieldDisposition | undefined): boolean {
    return disposition !== undefined && disposition !== "public";
}

/** True when a format input's value is withheld from every public place: its
 *  own disposition withholds, or an enclosing field declares "private". */
export function fieldValueIsWithheld(props: Pick<FieldFormatInputProps, "disposition" | "enclosingPrivate">): boolean {
    return props.enclosingPrivate === true || dispositionWithholds(props.disposition);
}
