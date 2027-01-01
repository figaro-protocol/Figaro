import type { FieldSpec } from "@figaro-protocol/sdk/clauses";

/** A field's shown name: its spec's label, else its own name. The same where
 *  the field is filled, where it is reported and where it is found missing. */
export const fieldLabel = (field: FieldSpec): string => field.label ?? field.name;
