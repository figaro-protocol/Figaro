/**
 * unitConversion — metric ↔ imperial helpers for catalog mass/volume.
 *
 * Storage on `CatalogItemMetadata.massGrams` / `volumeMl` is always
 * metric. These helpers do two jobs:
 *   - parse editor input in the member's chosen unit system into
 *     metric for storage (`parseInputToGrams`, `parseInputToMl`);
 *   - format stored metric values back to the member's unit system
 *     for display (`formatMass`, `formatVolume`).
 *
 * No conversion happens at storage. No conversion happens on-chain
 * (the geo validator's ABI tuple is metric: uint32 grams + uint32 ml).
 * Conversion is purely a UX edge.
 */

import type { UnitSystem } from "@figaro-protocol/sdk";

/** The units a catalog is shown in when it names none. */
export const DEFAULT_UNIT_SYSTEM: UnitSystem = "metric";

// ── Conversion constants ─────────────────────────────────────────────────────

/** 1 oz = 28.349523125 grams (international avoirdupois ounce). */
const GRAMS_PER_OUNCE = 28.349523125;
/** 1 US fluid ounce = 29.5735295625 milliliters. */
const ML_PER_FLOZ = 29.5735295625;
/** 1 inch = 25.4 millimeters (international inch). */
const MM_PER_INCH = 25.4;

// ── The one conversion, both ways ──────────────────────────────────────────
// `factor` is how many metric units one imperial unit holds.

function parseIn(input: string, factor: number, system: UnitSystem): number | undefined {
    const value = parseFloat(input.trim());
    if (!Number.isFinite(value) || value <= 0) return undefined;
    return system === "imperial" ? value * factor : value;
}

function toInput(metric: number | undefined, factor: number, system: UnitSystem): string {
    if (metric === undefined || metric <= 0) return "";
    return system === "imperial" ? (metric / factor).toFixed(2) : String(metric);
}

function format(
    metric: number | undefined,
    factor: number,
    system: UnitSystem,
    imperialSuffix: string,
    metricSuffix: string,
): string {
    if (metric === undefined || metric <= 0) return "";
    return system === "imperial" ? `${toInput(metric, factor, system)} ${imperialSuffix}` : `${metric} ${metricSuffix}`;
}

// ── Editor input parsing (member-typed string → metric number) ─────────────

/**
 * Parse a number the member typed in the editor into grams. When the
 * catalog's `unitSystem` is "imperial", the input is interpreted as
 * ounces. Returns `undefined` when the input is empty or not a finite
 * number; the caller treats undefined as "no mass on this item".
 */
export function parseInputToGrams(input: string, system: UnitSystem): number | undefined {
    return parseIn(input, GRAMS_PER_OUNCE, system);
}

/**
 * Parse a number the member typed in the editor into milliliters. When
 * the catalog's `unitSystem` is "imperial", the input is interpreted
 * as US fluid ounces. Returns `undefined` per `parseInputToGrams`.
 */
export function parseInputToMl(input: string, system: UnitSystem): number | undefined {
    return parseIn(input, ML_PER_FLOZ, system);
}

/**
 * Parse a number the member typed in the editor into millimeters — one
 * parcel dimension (length/width/height). When the catalog's
 * `unitSystem` is "imperial", the input is interpreted as inches.
 * Returns `undefined` per `parseInputToGrams`.
 */
export function parseInputToMm(input: string, system: UnitSystem): number | undefined {
    return parseIn(input, MM_PER_INCH, system);
}

// ── Stored value → editor input (metric → member's unit) ──────────────────

/**
 * Convert a stored gram value into a number the member's editor can
 * display. Returns "" for missing values so the input renders empty.
 * For imperial, returns ounces formatted to two decimals.
 */
export function gramsToInput(grams: number | undefined, system: UnitSystem): string {
    return toInput(grams, GRAMS_PER_OUNCE, system);
}

/**
 * Convert a stored ml value into a number the member's editor can
 * display. Returns "" for missing values. For imperial, returns US
 * fluid ounces formatted to two decimals.
 */
export function mlToInput(ml: number | undefined, system: UnitSystem): string {
    return toInput(ml, ML_PER_FLOZ, system);
}

/**
 * Convert a stored millimeter dimension into a number the member's
 * editor can display. Returns "" for missing values. For imperial,
 * returns inches formatted to two decimals.
 */
export function mmToInput(mm: number | undefined, system: UnitSystem): string {
    return toInput(mm, MM_PER_INCH, system);
}

// ── Display formatting (metric → human-readable string) ─────────────────────

/** Display unit-system labels — used by editor labels and display badges. */
export function massUnitLabel(system: UnitSystem): string {
    return system === "imperial" ? "oz" : "g";
}

export function volumeUnitLabel(system: UnitSystem): string {
    return system === "imperial" ? "fl oz" : "ml";
}

export function lengthUnitLabel(system: UnitSystem): string {
    return system === "imperial" ? "in" : "mm";
}

/**
 * Format a stored gram value for human-readable display. Returns
 * an empty string when grams is missing or zero. The output includes
 * the unit suffix.
 */
export function formatMass(grams: number | undefined, system: UnitSystem): string {
    return format(grams, GRAMS_PER_OUNCE, system, "oz", "g");
}

/**
 * Format a stored ml value for human-readable display. Returns an
 * empty string when ml is missing or zero. The output includes the
 * unit suffix.
 */
export function formatVolume(ml: number | undefined, system: UnitSystem): string {
    return format(ml, ML_PER_FLOZ, system, "fl oz", "ml");
}
