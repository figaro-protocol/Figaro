import type { Metadata } from "next";
import { TagPage, tagMetadata, tagParams, type TagRouteProps } from "../../_components/TagPage";

/** Static export: every entry the registry yields is a page; nothing else is. */
export const dynamicParams = false;

export function generateStaticParams() {
    return tagParams("for");
}

export function generateMetadata({ params }: TagRouteProps): Promise<Metadata> {
    return tagMetadata("for", params);
}

export default async function Page({ params }: TagRouteProps) {
    return <TagPage kind="for" slug={(await params).tag} />;
}
