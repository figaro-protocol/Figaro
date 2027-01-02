import { Input } from "@/components/ui/Input";

/** An explorer's search box over its rows. The query is the address's own
 *  (`q`), so the box holds no state. `what` names the rows it searches. */
export function SearchBox({ what, testId, q, onQuery, className = "max-w-sm" }: {
    what: string;
    testId: string;
    q: string;
    onQuery: (patch: { q: string }) => void;
    className?: string;
}) {
    return (
        <Input
            type="search"
            value={q}
            onChange={(e) => onQuery({ q: e.target.value })}
            placeholder={`Search ${what}…`}
            aria-label={`Search ${what}`}
            data-testid={testId}
            className={className}
        />
    );
}
