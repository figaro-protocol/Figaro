"use client";

import { ContentImage } from "@/components/shared/ContentImage";
import type { AssemblyChoice } from "@/lib/registries/assemblyChoices";

/**
 * The designer's own image for a process design, on every card that lists
 * `AssemblyChoice`s (the `/communities` cards and the explorer's rows). It
 * renders only what the pinned document names: a design that names no image,
 * or an image that fails to load, leaves nothing in its place. The `alt` is
 * the designer's own words, or empty.
 */
export function ProcessDesignImageView({ choice, className }: { choice: AssemblyChoice; className?: string }) {
    if (!choice.image) return null;
    return (
        <ContentImage
            src={choice.image.uri}
            alt={choice.image.alt}
            className={className ?? "w-full h-40 rounded object-cover"}
            fallback={null}
        />
    );
}
