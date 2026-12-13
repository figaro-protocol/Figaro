// The nav, one source for every rendering:
//
// - `MARKETING_MAP` is the site tree: the three doors, each with its door page
//   and its menu. `NavTreeRow` renders it on desktop; `NAV_LINKS_MARKETING_DRAWER`
//   flattens it for the marketing mobile drawer.
//
// - `NAV_LINKS` is the three doors alone (one link per door page), DERIVED from
//   `MARKETING_MAP`: the (app) drawer's Publication group and the drawer's
//   default. The logo links home; no "Home" item here.
//
// - `NAV_LINKS_APP_PRIMARY` is the "Your wallet" menu (`WALLET_MENU`): the app
//   pages, the fourth menu on desktop and a group of its own in both drawers.
//   On a marketing page these are plain links; the page loads no wallet.
//
// - `NAV_LINKS_APP_DRAWER` is the (app) mobile drawer: the doors, then the
//   wallet's pages.
export interface NavLink {
    href: string;
    label: string;
    description?: string;
    isSectionHeader?: boolean;
    /** A path this export does not serve (the docs-site, a separate build
     *  under `/docs` on the same host): rendered as a plain `<a>`, never the
     *  client-side Link, so the browser loads it as a page. */
    external?: boolean;
}

/** One door of the site: its name, its door page, and its menu. */
interface NavDoor {
    section: string;
    /** The door page. The door's name in the bar links it, so the menu never repeats it. */
    door: string;
    links: NavLink[];
}

/**
 * The marketing map — the site tree, three doors, one per section of
 * `lib/shared/sections.json`: Participate, Build, Research. Each door names its
 * door page in `door`; the door's name in the bar already links that page, so
 * the menu lists only what is behind the door, in reading order, not
 * alphabetical — seven entries at most. A page the section map gives to a door
 * and its menu does not list sits behind a listed entry (the page that links
 * it). Labels derive from each page's own `metadata.title` minus the site
 * suffix; the one `external` entry, the builder manual, is the docs-site, a
 * separate build under `/docs`. App pages are never in a door's menu: they are
 * the "Your wallet" menu (`NAV_LINKS_APP_PRIMARY`). `(reference)` is footer
 * chrome, never nav; papers are reached through Working Groups — the corpus
 * has ONE surface.
 * The mechanical half is no door page in its own menu, no app page in a door's
 * menu, every page of a door listed or declared behind a listed entry, the
 * seven-entry cap, label==metadata.title and breadcrumb doorways
 * (`scripts/lint-nav-structure.sh`); section order and names are the
 * maintainer's word.
 * ONE source, two renderings: `NavTreeRow` (desktop disclosure submenus) and
 * `NAV_LINKS_MARKETING_DRAWER` (mobile, flattened with section headers).
 */
export const MARKETING_MAP: NavDoor[] = [
    {
        section: "Participate",
        door: "/participate",
        links: [
            { href: "/communities", label: "What you can trade" },
            { href: "/trade", label: "Find sellers, agree a price" },
            { href: "/members", label: "Sell: publish a profile" },
            { href: "/agents/worked-example", label: "One process, amount by amount" },
            { href: "/data/yours", label: "Your data" },
            { href: "/faq", label: "Before your first trade" },
        ],
    },
    {
        section: "Build",
        door: "/terms",
        links: [
            { href: "/clauses", label: "Clauses" },
            { href: "/processes", label: "Process designs" },
            { href: "/composition", label: "Composition" },
            { href: "/rpgf", label: "Designer rewards" },
            { href: "/terms/faq", label: "Designers' questions" },
            { href: "/agents", label: "Software agents" },
            { href: "/docs/", label: "Builder manual", external: true },
        ],
    },
    {
        section: "Research",
        door: "/research",
        links: [
            { href: "/working-groups", label: "Working Groups" },
            { href: "/kernel", label: "Mechanism" },
            { href: "/invariants", label: "Invariants" },
            { href: "/core", label: "The Core's contracts" },
            { href: "/security", label: "Security" },
            { href: "/data", label: "Evidence" },
            { href: "/tokenomics", label: "The florin" },
        ],
    },
];

export const NAV_LINKS: NavLink[] = MARKETING_MAP.map((group) => ({ href: group.door, label: group.section }));

/** The name of the app pages' own menu, on desktop and in both drawers. */
export const WALLET_MENU = "Your wallet";

// The "Your wallet" menu. Every entry MUST be a route that lives in `app/(app)/`
// (`scripts/lint-nav-structure.sh` holds it); no door's menu lists one. The
// marketing tier renders these as plain links and loads no wallet
// (`tests/lib/marketingWalletScope.test.ts`). Connecting is a signing
// prerequisite, never a login: every page here reads before a wallet connects.
export const NAV_LINKS_APP_PRIMARY: NavLink[] = [
    // The buyer's start-order verb — the wallet browses bonded sellers and opens
    // the chosen seller's process runtime, where a commitment begins. NOT
    // interchangeable with `/members/manage`, which is the wallet's own registration
    // surface (register a wallet in MembersRegistry, or manage that entry). Both
    // read a registry; they serve opposite roles, so both are listed.
    { href: "/discover", label: "Discover" },
    // The wallet's single actor-neutral order list (every order it is on as
    // buyer OR seller, plus anything awaiting its action).
    { href: "/orders", label: "Your orders" },
    { href: "/members/manage", label: "Manage membership" },
    // The designer rewards' runtime surface (read your accrual, claim a
    // closed period) — the composed UsageCounter + RpgfMinter; claiming is
    // permissionless network participation.
    { href: "/rewards", label: "Claim rewards" },
    { href: "/audit", label: "Audit a trade" },
    // The graphs' query surface — a READING tool, open with no wallet.
    { href: "/data/explore", label: "Data explorer" },
];

// The (app) drawer: the doors, then the wallet's pages. It SPREADS both lists
// instead of re-listing them — a hand-copy drifts the moment one surface gains
// an entry and the other is forgotten.
export const NAV_LINKS_APP_DRAWER: NavLink[] = [
    { isSectionHeader: true, label: "Publication", href: "" },
    ...NAV_LINKS,
    { isSectionHeader: true, label: WALLET_MENU, href: "" },
    ...NAV_LINKS_APP_PRIMARY,
];

// The marketing mobile drawer: the three doors, each with its door page first
// (on a phone there is no bar beside the group to carry the door's link), then
// the wallet's pages. Grouped like `NAV_LINKS_APP_DRAWER` so the whole map is
// one tap away.
export const NAV_LINKS_MARKETING_DRAWER: NavLink[] = [
    ...MARKETING_MAP.flatMap((group) => [
        { isSectionHeader: true, label: group.section, href: "" } as NavLink,
        { href: group.door, label: group.section },
        ...group.links,
    ]),
    { isSectionHeader: true, label: WALLET_MENU, href: "" },
    ...NAV_LINKS_APP_PRIMARY,
];
