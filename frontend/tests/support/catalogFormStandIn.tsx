/**
 * `OnboardingCatalogForm` stood in for a test of what a save does: two
 * buttons, "save no items" and one under the label a test gives, each handing
 * its items to `onSave` in metric units; the error the page hands down shows
 * under them. The form's own validation is its tests'. For a `vi.mock`
 * factory, reached by `await import`.
 */
import React from "react";
import type { CatalogItemMetadata, UnitSystem } from "@/lib/registries/memberCatalogMetadata";

/** `swallowRefusal` is for a test whose save is refused on purpose: the
 *  rejection is the page's to show, and is not left unhandled here. */
export function catalogFormStandIn(label: string, items: () => CatalogItemMetadata[], swallowRefusal = false) {
    const settle = (saving: Promise<void>) => void (swallowRefusal ? saving.catch(() => undefined) : saving);
    return {
        OnboardingCatalogForm: ({ onSave, externalError }: {
            onSave: (items: CatalogItemMetadata[], unitSystem: UnitSystem) => Promise<void>; externalError?: string | null;
        }) => (
            <div data-testid="catalog-form">
                <button type="button" onClick={() => settle(onSave([], "metric"))}>save no items</button>
                <button type="button" onClick={() => settle(onSave(items(), "metric"))}>{label}</button>
                {externalError && <p data-testid="form-error">{externalError}</p>}
            </div>
        ),
    };
}
