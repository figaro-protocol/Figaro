"use client";

import { ContentImage } from "@/components/shared/ContentImage";
import type { ProcessDesignChoice, ProcessDesignImage } from "@/lib/registries/processDesignChoices";

/**
 * The designer's own image for a process design, wherever one is shown: on
 * every card that lists `ProcessDesignChoice`s (the `/communities` cards and the
 * explorer's rows), and on the designer view page, which passes the image
 * `processDesignImageOf` reads from the pinned document it hydrated. It
 * renders only what the pinned document names: a design that names no image,
 * or an image that fails to load, leaves nothing in its place. The `alt` is
 * the designer's own words, or empty.
 */
export function ProcessDesignImageView(
    props: ({ choice: ProcessDesignChoice } | { image: ProcessDesignImage | null }) & { className?: string },
) {
    const image = "choice" in props ? props.choice.image : props.image;
    if (!image) return null;
    return (
        <ContentImage
            src={image.uri}
            alt={image.alt}
            className={props.className ?? "w-full h-40 rounded object-cover"}
            fallback={null}
        />
    );
}
