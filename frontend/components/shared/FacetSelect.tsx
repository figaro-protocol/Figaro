import { Select } from "@/components/ui/Select";

/** One facet of an explorer: its label and the choice it takes. The label
 *  stands beside the choice, or above it where the row's other controls are
 *  labelled above (`stacked`). */
export function FacetSelect<V extends string>({ label, value, options, onChange, testId, stacked = false }: {
    label: string;
    value: V;
    options: readonly { value: V; label: string }[];
    onChange: (value: V) => void;
    testId: string;
    stacked?: boolean;
}) {
    return (
        <label className={stacked ? "text-xs text-ink-muted space-y-1" : "text-sm text-ink-muted flex items-center gap-2"}>
            <span className={stacked ? "block" : undefined}>{label}</span>
            <Select
                value={value}
                onChange={(e) => onChange(e.target.value as V)}
                data-testid={testId}
                className={stacked ? undefined : "w-auto"}
            >
                {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
        </label>
    );
}
