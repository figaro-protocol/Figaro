import type { Metadata } from "next";
import { TagPage, tagMetadata, tagParams, type TagRouteProps } from "../../_components/TagPage";

/** Static export: every entry the registry yields is a page; nothing else is. */
export const dynamicParams = false;

export function generateStaticParams() {
    return tagParams("on");
}

export function generateMetadata({ params }: TagRouteProps): Promise<Metadata> {
    return tagMetadata("on", params);
}

export default async function Page({ params }: TagRouteProps) {
    return <TagPage kind="on" slug={(await params).tag} />;
}
