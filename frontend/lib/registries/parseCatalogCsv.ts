/**
 * lib/registries/parseCatalogCsv.ts
 *
 * Minimal RFC-4180-ish CSV parser scoped to the member catalog
 * import surface in OnboardingCatalogForm. Handles quoted fields,
 * embedded commas/quotes/newlines, and column-header rebinding.
 *
 * NOT a general-purpose CSV library — accepts UTF-8 text, returns
 * `CatalogItemMetadata[]` (the wizard's row shape). For anything
 * fancier (BOM handling, custom delimiters, streaming) the member
 * should pre-process their export.
 *
 * Accepted column headers (case-insensitive, any order; required
 * columns must be present):
 *
 *   name           — required, non-empty after trim
 *   price          — required, a decimal amount in whole token units
 *                    (`isDecimalAmountString`: "180", "0.25"; never "1,000")
 *   description    — optional
 *   category       — optional (absent when the member fills none)
 *   image          — optional, IPFS or HTTP URI
 *   available      — optional, "true"/"false"/"1"/"0" (default true)
 *   massGrams      — optional, parsed as number
 *   volumeMl       — optional, parsed as number
 *   lengthMm       — optional, parsed as number (parcel dimension)
 *   widthMm        — optional, parsed as number (parcel dimension)
 *   heightMm       — optional, parsed as number (parcel dimension)
 *   pricingPolicy  — optional, "fixed" (default) or "rate"
 *   rateUnit       — optional, a rate's editorial unit label ("km", "hour")
 *   rateQuantitySource — optional, a rate's quantity-source registry key
 *
 * Any other columns are silently ignored. Rows missing a required
 * field land in `errors`; the caller can decide whether to surface
 * partial-import vs. block.
 */

import { isDecimalAmountString } from "@figaro-protocol/sdk";
import type {
    CatalogItemMetadata,
} from "@/lib/registries/memberCatalogMetadata";

/** Why a price string is refused, for the import's and the form's messages:
 *  the amount grammar of `isDecimalAmountString`. */
export const PRICE_FORMAT_REASON =
    'price must be a decimal amount in whole token units, such as "180" or "0.25", with no sign, currency symbol or thousands separator';

export interface CatalogCsvParseResult {
    items: CatalogItemMetadata[];
    errors: string[];
}

/** A new catalog row's id, for the import and the form. */
export function uid(): string {
    return Math.random().toString(36).slice(2, 10);
}

/**
 * The rows of a CSV text, each as its fields, read in one pass so one quote
 * rule decides both. A `"` opens a quoted field only at the field's start:
 * commas and newlines inside it are content and `""` is a literal quote. A `"`
 * anywhere else is content (`Pipe 5"`). Blank lines are no rows. `unclosedRow`
 * is the index of the row whose quoted field the text ends inside, or null.
 */
function readRows(text: string): { rows: string[][]; unclosedRow: number | null } {
    const normalized = text.replace(/\r\n?/g, "\n");
    const rows: string[][] = [];
    let row: string[] = [];
    let buf = "";
    let inQuotes = false;
    const endRow = () => {
        row.push(buf);
        if (row.length > 1 || buf.trim() !== "") rows.push(row);
        row = [];
        buf = "";
    };
    for (let i = 0; i < normalized.length; i += 1) {
        const ch = normalized[i];
        if (inQuotes) {
            if (ch !== '"') buf += ch;
            else if (normalized[i + 1] === '"') {
                buf += '"';
                i += 1;
            } else inQuotes = false;
        } else if (ch === '"' && buf.length === 0) inQuotes = true;
        else if (ch === ",") {
            row.push(buf);
            buf = "";
        } else if (ch === "\n") endRow();
        else buf += ch;
    }
    if (inQuotes) return { rows, unclosedRow: rows.length };
    endRow();
    return { rows, unclosedRow: null };
}

function parseBoolean(value: string): boolean {
    const v = value.trim().toLowerCase();
    if (v === "false" || v === "0" || v === "no" || v === "n") return false;
    return true;
}


function parseNumber(value: string): number | undefined {
    const v = value.trim();
    if (!v) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
}

export function parseCatalogCsv(text: string): CatalogCsvParseResult {
    const { rows, unclosedRow } = readRows(text);
    const unclosed = unclosedRow === null
        ? []
        : [`Row ${unclosedRow + 1}: a field opens with a quotation mark that is never closed, so this row and every row after it were not read.`];
    if (rows.length === 0 && unclosed.length > 0) return { items: [], errors: unclosed };
    if (rows.length === 0) {
        return { items: [], errors: ["File is empty."] };
    }

    const headerTokens = rows[0].map((h) => h.trim().toLowerCase());
    const idx = (name: string) => headerTokens.indexOf(name.toLowerCase());

    const nameCol = idx("name");
    const priceCol = idx("price");
    if (nameCol < 0 || priceCol < 0) {
        return {
            items: [],
            errors: [
                `Header row must include "name" and "price". Found: ${headerTokens.join(", ") || "(empty)"}`,
            ],
        };
    }

    const descCol = idx("description");
    const catCol = idx("category");
    const imgCol = idx("image");
    const availCol = idx("available");
    const massCol = idx("massgrams");
    const volCol = idx("volumeml");
    const lengthCol = idx("lengthmm");
    const widthCol = idx("widthmm");
    const heightCol = idx("heightmm");
    const policyCol = idx("pricingpolicy");
    const rateUnitCol = idx("rateunit");
    const rateSourceCol = idx("ratequantitysource");

    const items: CatalogItemMetadata[] = [];
    const errors: string[] = [];

    for (let r = 1; r < rows.length; r += 1) {
        const cells = rows[r];
        const get = (i: number) => (i >= 0 && i < cells.length ? cells[i] : "");
        const name = get(nameCol).trim();
        const price = get(priceCol).trim();
        if (!name || !price) {
            errors.push(`Row ${r + 1}: missing required name or price.`);
            continue;
        }
        if (!isDecimalAmountString(price)) {
            errors.push(`Row ${r + 1} ("${name}"): ${PRICE_FORMAT_REASON} (got "${price}").`);
            continue;
        }
        const item: CatalogItemMetadata = {
            id: uid(),
            name,
            price,
            category: get(catCol).trim() || undefined,
            available: availCol >= 0 ? parseBoolean(get(availCol)) : true,
        };
        const description = get(descCol).trim();
        if (description) item.description = description;
        const image = get(imgCol).trim();
        if (image) item.image = image;
        const mass = parseNumber(get(massCol));
        if (mass !== undefined) item.massGrams = mass;
        const volume = parseNumber(get(volCol));
        if (volume !== undefined) item.volumeMl = volume;
        const length = parseNumber(get(lengthCol));
        if (length !== undefined) item.lengthMm = length;
        const width = parseNumber(get(widthCol));
        if (width !== undefined) item.widthMm = width;
        const height = parseNumber(get(heightCol));
        if (height !== undefined) item.heightMm = height;
        const policy = get(policyCol).trim().toLowerCase();
        if (policy === "rate") {
            item.pricingPolicy = "rate";
            const rateUnit = get(rateUnitCol).trim();
            if (rateUnit) item.rateUnit = rateUnit;
            const rateSource = get(rateSourceCol).trim();
            if (rateSource) item.rateQuantitySource = rateSource;
        } else if (policy && policy !== "fixed") {
            errors.push(`Row ${r + 1}: pricingPolicy must be "fixed" or "rate" (got "${policy}").`);
            continue;
        }
        items.push(item);
    }

    return { items, errors: [...errors, ...unclosed] };
}
