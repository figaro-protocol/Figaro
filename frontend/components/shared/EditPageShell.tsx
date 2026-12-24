import type { ReactNode } from "react";

/**
 * The frame of a page that edits one thing: its heading, the lead beneath it
 * (`lead`: one paragraph's content, with `moreLead` for a second), then the
 * page's forms. The five member edit pages and `/endpoints` share it.
 */
export function EditPageShell({ title, lead, moreLead, children }: {
    title: string;
    lead: ReactNode;
    moreLead?: ReactNode;
    children: ReactNode;
}) {
    return (
        <section className="container mx-auto px-6 pt-24 pb-24 max-w-2xl space-y-10">
            <div>
                <h1 className="text-heading-h1 text-ink-heading mb-4">
                    {title}
                </h1>
                <p className="text-body-lead text-ink-body">
                    {lead}
                </p>
                {moreLead && (
                    <p className="text-body-lead text-ink-body mt-4">
                        {moreLead}
                    </p>
                )}
            </div>
            {children}
        </section>
    );
}
