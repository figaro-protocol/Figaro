/** One crumb of a breadcrumb trail: the shape the explorers build and
 *  `components/shared/Breadcrumb` renders. */
export interface BreadcrumbItem {
    /** Crumb text. */
    label: string;
    /** Omit on the current (usually last) crumb — it renders as plain text,
     *  never a link to itself. */
    href?: string;
}
