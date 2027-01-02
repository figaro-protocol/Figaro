import { ButtonHTMLAttributes, forwardRef } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/shared/utils";

// Every color, border and ring value resolves to a token of
// lib/shared/designTokenValues.ts; the shape is the `tile` radius shared by
// every other button on the site (globals.css's base `button` rule).
// `default` is the filled-sumi shape rather than
// `bg-accent`: accent is capped at ONE surface per page and this variant
// is the site-wide default, so accent here would stack CTAs on any page
// with two buttons. It is never `ink-heading` under `text-paper`: white on
// the amber computes 5.35:1 yet does not read; amber is for text, borders
// and current-markers on light grounds only. Hover goes to `ink-body`.
//
// Hover follows the control's job, not its shape: a call to action inverts
// its fill (`CtaLink`); a utility control (an outline button in a form,
// toolbar or table row) warms to `bg-subtle` and does not invert.
//
// Every variant declares a border, the transparent ones included, so a
// change of variant never moves the layout by a pixel.
const buttonVariants = cva(
    "inline-flex items-center justify-center rounded-tile text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-focus disabled:pointer-events-none disabled:opacity-50",
    {
        variants: {
            variant: {
                default: "bg-ink-primary text-paper border border-ink-primary hover:bg-ink-body",
                destructive: "bg-error text-paper border border-error hover:bg-error/90",
                outline: "border border-default-strong bg-paper hover:bg-subtle text-ink-primary",
                secondary: "bg-subtle text-ink-primary border border-default hover:bg-subtle-hover",
                ghost: "bg-transparent text-ink-primary border border-transparent hover:bg-subtle",
                link: "bg-transparent border border-transparent text-ink-primary underline-offset-4 hover:underline",
                // A secondary act set in muted text beside or under the thing it
                // acts on (a "Cancel" beside a confirm, an "+ Add item" under a
                // list): no fill at rest or on hover, the text darkens. Flush
                // with the text around it (no side padding, below).
                quiet: "bg-transparent border border-transparent text-ink-muted hover:text-ink-heading",
                // The same, underlined: a muted text link that opens an act
                // (a "Delete catalog entirely" under a form).
                quietLink: "bg-transparent border border-transparent text-ink-muted underline underline-offset-4 hover:text-ink-heading",
                // A small act beside the field or row it acts on (a field's
                // "Clear", a list's "Remove", a preset): outline's paper fill
                // under the lighter border and body text, and on hover the
                // border darkens with no fill.
                outlineSoft: "border border-default bg-paper text-ink-body hover:border-default-strong",
            },
            size: {
                // min-h-11 (44px) satisfies WCAG 2.5.5 Target Size.
                default: "min-h-11 px-4 py-2",
                sm: "min-h-11 px-3 text-xs",
                lg: "min-h-12 px-8",
                icon: "min-h-11 min-w-11 h-11 w-11",
                // 28px — clears WCAG 2.5.8 Target Size (Minimum, AA: 24 CSS
                // px) but NOT 2.5.5 (AAA: 44). Admissible only in a dense
                // tool row acting on the content beside it; never a primary
                // CTA, never a lone control. `px-3` plus a real label keeps
                // the width past 24px too — a compact ICON-only button would
                // not, so use size="icon" for those. When a page's primary
                // action sits in a dense tool row (the designer's toolbar),
                // the row's consistency wins and the whole row is compact.
                // Two 28px targets need a real gap between them, or they fail
                // WCAG 2.5.8's spacing test.
                compact: "min-h-7 px-3 py-1.5 text-xs rounded",
                // Compact's 28px height and its rules, one step smaller in
                // text and padding, square-cornered: a control inside a form
                // field's own row.
                mini: "min-h-7 px-2 py-1 text-[11px] rounded",
                // No box: a text-link action set inside a sentence or a line of
                // text (a "clear", a facet link on a table cell), or a glyph on a
                // zoomable canvas node that the caller sizes. WCAG 2.5.5's Inline
                // exception covers the text case and the glyph scales with the
                // canvas zoom; never a standalone control on a page.
                inline: "p-0",
            },
        },
        // The quiet looks are text among text: no side padding at any size.
        compoundVariants: [{ variant: ["quiet", "quietLink"], class: "px-0" }],
        defaultVariants: {
            variant: "default",
            size: "default",
        },
    }
);

interface ButtonProps
    extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> { }

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
    ({ className, variant, size, ...props }, ref) => {
        return (
            <button
                className={cn(buttonVariants({ variant, size, className }))}
                ref={ref}
                style={{ touchAction: "manipulation" }} // Prevents double-tap zoom
                {...props}
            />
        );
    }
);
Button.displayName = "Button";

export { Button, buttonVariants };
