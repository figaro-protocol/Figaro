/**
 * MemberBelonging — the rosette on a member's page: a heavy ring for each
 * token, a light ring for each process design, the list beside it saying the
 * same in words with a link into the explorer for each, and each source's own
 * line saying whether it was read.
 */
import React from "react";
import { describe, expect, it } from "vitest";
import "../support/plainLinks";
import { render, screen, within } from "@testing-library/react";
import { BELONGING_RING_CAP, MemberBelongingView } from "@/components/members/MemberBelonging";
import { designMarketHref, memberBelonging, tokenMarketHref } from "@/lib/data/memberBelonging";
import { ABSENT, FAILED, PENDING, present } from "@/lib/shared/networkRead";
import { BELONGING_PROFILE, GATED, TOKEN_2, TOKEN_3, UNGATED, UNLOADED, belongingFacts } from "../support/belongingFacts";
import { ERROR_TEXT } from "../support/readStates";
import { SELLER, TOKEN } from "../support/parties";

const balances = new Map<string, bigint | null>([[TOKEN, 5n], [TOKEN_2, 0n], [TOKEN_3, null]]);
const whole = () => memberBelonging(SELLER, present(BELONGING_PROFILE), present(belongingFacts()), present(balances));
const rings = (container: HTMLElement, kind: "token" | "design") => [...container.querySelectorAll(`circle[data-ring="${kind}"]`)];

describe("MemberBelongingView — every source read", () => {
    it("draws one heavy ring per token and one light ring per process design, the gated design inside its token's ring", () => {
        const { container } = render(<MemberBelongingView belonging={whole()} />);
        const tokens = rings(container, "token");
        const designs = rings(container, "design");
        expect(tokens).toHaveLength(3);
        expect(designs).toHaveLength(3);
        // Told apart by line weight, and the unread gate by dashes: no colour.
        expect(new Set(tokens.map((c) => c.getAttribute("stroke-width")))).toEqual(new Set(["2.5"]));
        expect(new Set(designs.map((c) => c.getAttribute("stroke-width")))).toEqual(new Set(["0.75"]));
        expect(new Set([...tokens, ...designs].map((c) => c.getAttribute("class")))).toEqual(new Set(["stroke-ink-primary"]));
        // D1 is gated by T1: on T1's axis, inside it. D2 pins none, D3 was not read.
        expect(designs.map((c) => c.getAttribute("data-within"))).toEqual(["T1", null, null]);
        expect(designs.map((c) => c.getAttribute("stroke-dasharray"))).toEqual([null, null, "3 3"]);
        expect(Number(designs[0].getAttribute("r"))).toBeLessThan(Number(tokens[0].getAttribute("r")));
        expect(designs[0].getAttribute("cx")).toBe(tokens[0].getAttribute("cx"));

        const svg = container.querySelector("svg")!;
        expect(svg).toHaveAttribute("aria-labelledby", "member-belonging-title member-belonging-desc");
        expect(container.querySelector("#member-belonging-desc")?.textContent).toContain("D1 inside T1");
        expect(container.querySelector("#member-belonging-desc")?.textContent).toContain("was not read: D3");
    });

    it("says the same in words beside the figure, each token and design by its ring's label", () => {
        render(<MemberBelongingView belonging={whole()} />);
        expect(screen.getByTestId(`belonging-token-${TOKEN}`).textContent).toBe(
            "T1 TKN: named in its profile; holds some now; took part in 2 processes in it (2 orders as buyer, 1 as seller); gates D1.",
        );
        expect(screen.getByTestId(`belonging-token-${TOKEN_2}`).textContent).toContain("T2 TWO: not named in its profile; holds none now; took part in 1 process in it");
        expect(screen.getByTestId(`belonging-token-${TOKEN_3}`).textContent).toContain("the token did not answer for a balance; took part in no process in it that this page read; gates D1.");
        expect(screen.getByTestId(`belonging-design-${GATED}`).textContent).toBe(
            "D1 Equipment hire: not bound in its profile; took part in 1 process under it (2 orders as buyer, 0 as seller); token-gated in T1 TKN, T3 0x0000…00c3.",
        );
        expect(screen.getByTestId(`belonging-design-${UNGATED}`).textContent).toContain("bound in its profile; took part in 1 process under it (0 orders as buyer, 1 as seller); pins no token");
        expect(screen.getByTestId(`belonging-design-${UNLOADED}`).textContent).toContain("took part in no process under it that this page read; token gate not read.");
    });

    it("links each token to its market by token and each process design to its market by design", () => {
        render(<MemberBelongingView belonging={whole()} />);
        const tokenLinks = within(screen.getByTestId("belonging-tokens")).getAllByRole("link").map((a) => a.getAttribute("href"));
        expect(tokenLinks).toEqual([TOKEN, TOKEN_2, TOKEN_3].map(tokenMarketHref));
        const designLinks = within(screen.getByTestId("belonging-designs")).getAllByRole("link").map((a) => a.getAttribute("href"));
        expect(designLinks).toEqual([GATED, UNGATED, UNLOADED].map(designMarketHref));
    });

    it("tells each source in its own line, the balances as asked of the listed tokens only", () => {
        render(<MemberBelongingView belonging={whole()} />);
        expect(screen.getByTestId("belonging-source-profile").textContent).toContain("names 1 token and binds 2 process designs");
        const took = screen.getByTestId("belonging-source-participation").textContent ?? "";
        expect(took).toContain("took part in 2 tokens and under 2 process designs");
        expect(took).toContain("1 process of its own has no process design this page could recover");
        const held = screen.getByTestId("belonging-source-holdings").textContent ?? "";
        expect(held).toContain("asked of the 3 tokens listed here and of no other; 1 of them answered with a balance above zero");
        expect(held).toContain("not every token the wallet holds");
        expect(screen.getByTestId("member-belonging").textContent).not.toMatch(ERROR_TEXT);
        expect(screen.getByTestId("member-belonging").textContent).not.toMatch(/member of|eligible|verified|permission|whitelist/i);
    });
});

describe("MemberBelongingView — a source not read is told as not read", () => {
    it("failed orders: the failure is said, the profile's rings stay, and no line says the wallet took part in nothing", () => {
        const { container } = render(<MemberBelongingView belonging={memberBelonging(SELLER, present(BELONGING_PROFILE), FAILED, FAILED)} />);
        expect(screen.getByTestId("belonging-source-participation").textContent).toMatch(ERROR_TEXT);
        expect(screen.getByTestId("belonging-source-holdings").textContent).toMatch(ERROR_TEXT);
        expect(rings(container, "token")).toHaveLength(1);
        expect(rings(container, "design")).toHaveLength(2);
        const line = screen.getByTestId(`belonging-token-${TOKEN}`).textContent ?? "";
        expect(line).toBe("T1 TKN: named in its profile; balance not read; orders not read.");
        expect(line).not.toMatch(/took part in no|holds none/);
    });

    it("pending reads: each says it is not read yet, and nothing is told as failed or as none", () => {
        render(<MemberBelongingView belonging={memberBelonging(SELLER, present(BELONGING_PROFILE), PENDING, PENDING)} />);
        expect(screen.getByTestId("belonging-source-participation")).toHaveAttribute("data-source-state", "pending");
        expect(screen.getByTestId("belonging-source-participation").textContent).toContain("Not read yet");
        expect(screen.getByTestId("belonging-source-holdings").textContent).toContain("Not read yet");
        expect(screen.getByTestId("member-belonging").textContent).not.toMatch(ERROR_TEXT);
    });

    it("no ring to draw: orders unread reads as unknown, orders read and empty reads as an answer", () => {
        const { container, unmount } = render(<MemberBelongingView belonging={memberBelonging(SELLER, present({}), PENDING, PENDING)} />);
        expect(container.querySelector("svg")).toBeNull();
        expect(screen.getByTestId("belonging-empty").textContent).toContain("the orders were not read");
        expect(screen.getByTestId("belonging-empty").textContent).toContain("not known here");
        unmount();

        const none = belongingFacts({
            participation: { boundary: "protocol-derived", wallet: SELLER, designs: [], tokens: [], unattributed: { processCount: 0, ordersAsBuyer: 0, ordersAsSeller: 0 } },
            recovering: true,
        });
        render(<MemberBelongingView belonging={memberBelonging(SELLER, present({}), present(none), present(new Map()))} />);
        expect(screen.getByTestId("belonging-empty").textContent).toContain("No token and no process design is named by what this page read");
        const took = screen.getByTestId("belonging-source-participation").textContent ?? "";
        expect(took).toContain("This page read no order this wallet took part in. An order outside what it read is unknown.");
        expect(took).toContain("still being recovered");
        expect(screen.getByTestId("belonging-source-holdings").textContent).toContain("no balance was asked for");
    });
});

describe("MemberBelongingView — a wallet with no profile, and a profile not read", () => {
    it("no profile: the profile's line says so, the rings are what the wallet took part in, and no token line speaks of a profile", () => {
        const { container } = render(<MemberBelongingView belonging={memberBelonging(SELLER, present(null), present(belongingFacts()), present(balances))} />);
        const line = screen.getByTestId("belonging-source-profile");
        expect(line).toHaveAttribute("data-source-state", "present");
        expect(line.textContent).toContain("This wallet has no member profile among those this page read");
        expect(line.textContent).not.toMatch(/names 0 tokens|\bnone\b/i);
        expect(rings(container, "token")).toHaveLength(3);
        expect(rings(container, "design")).toHaveLength(2);
        expect(screen.getByTestId(`belonging-token-${TOKEN}`).textContent).toBe(
            "T1 0x0000…00c1: holds some now; took part in 2 processes in it (2 orders as buyer, 1 as seller); gates D1.",
        );
        expect(screen.getByTestId(`belonging-design-${UNGATED}`).textContent).toMatch(/^D2 0xb2b2…b2b2: took part in 1 process under it/);
        const text = screen.getByTestId("member-belonging").textContent ?? "";
        expect(text).not.toMatch(/None named|named in its profile|bound in its profile/);
        expect(text).not.toMatch(ERROR_TEXT);
    });

    it("no profile and nothing taken part in: an answer in each line, and no ring", () => {
        const none = belongingFacts({
            participation: { boundary: "protocol-derived", wallet: SELLER, designs: [], tokens: [], unattributed: { processCount: 0, ordersAsBuyer: 0, ordersAsSeller: 0 } },
        });
        const { container, unmount } = render(<MemberBelongingView belonging={memberBelonging(SELLER, present(null), present(none), present(new Map()))} />);
        expect(container.querySelector("svg")).toBeNull();
        expect(screen.getByTestId("belonging-source-profile").textContent).toContain("has no member profile");
        expect(screen.getByTestId("belonging-source-participation").textContent).toContain("This page read no order this wallet took part in");
        unmount();
        render(<MemberBelongingView belonging={memberBelonging(SELLER, present(null), FAILED, PENDING)} />);
        expect(screen.getByTestId("belonging-empty").textContent).toContain("The wallet has no member profile here, and the orders were not read");
    });

    it("a profile not read says so in its own line and on each ring's line, as failed, pending or with nothing to read", () => {
        const { unmount } = render(<MemberBelongingView belonging={memberBelonging(SELLER, FAILED, present(belongingFacts()), present(balances))} />);
        expect(screen.getByTestId("belonging-source-profile").textContent).toMatch(ERROR_TEXT);
        expect(screen.getByTestId(`belonging-token-${TOKEN}`).textContent).toMatch(/^T1 0x0000…00c1: profile not read; holds some now;/);
        expect(screen.getByTestId(`belonging-design-${GATED}`).textContent).toMatch(/^D1 Equipment hire: profile not read; took part in 1 process/);
        unmount();

        const pending = render(<MemberBelongingView belonging={memberBelonging(SELLER, PENDING, present(belongingFacts()), PENDING)} />);
        expect(screen.getByTestId("belonging-source-profile")).toHaveAttribute("data-source-state", "pending");
        expect(screen.getByTestId("belonging-source-profile").textContent).toBe("Not read yet: the member profiles are being read.");
        expect(screen.getByTestId("member-belonging").textContent).not.toMatch(ERROR_TEXT);
        expect(screen.getByTestId("member-belonging").textContent).not.toContain("has no member profile");
        pending.unmount();

        render(<MemberBelongingView belonging={memberBelonging(SELLER, ABSENT, PENDING, PENDING)} />);
        expect(screen.getByTestId("belonging-source-profile").textContent).toBe("Not read: there was nothing to read the member profiles from.");
        expect(screen.getByTestId("belonging-empty").textContent).toContain("The profile was not read, and the orders were not read");
    });

    it("takes the heading level of the page that draws it, the lists one below", () => {
        const { container, unmount } = render(<MemberBelongingView belonging={whole()} />);
        expect([...container.querySelectorAll("h2, h3, h4")].map((h) => h.tagName)).toEqual(["H2", "H3", "H3"]);
        unmount();
        const under = render(<MemberBelongingView heading="h3" belonging={whole()}><p>where it stands</p></MemberBelongingView>);
        expect([...under.container.querySelectorAll("h2, h3, h4")].map((h) => h.tagName)).toEqual(["H3", "H4", "H4"]);
        expect(under.container.textContent).toContain("where it stands");
    });
});

describe("MemberBelongingView — the window", () => {
    it("draws and lists a stated window of a long set, in address order", () => {
        const many = Array.from({ length: BELONGING_RING_CAP + 3 }, (_, i) => ({ address: `0x${(i + 1).toString(16).padStart(40, "0")}` }));
        const { container } = render(<MemberBelongingView belonging={memberBelonging(SELLER, present({ acceptedTokens: many }), PENDING, PENDING)} />);
        expect(rings(container, "token")).toHaveLength(BELONGING_RING_CAP);
        expect(screen.getByTestId("belonging-tokens").children).toHaveLength(BELONGING_RING_CAP);
        expect(screen.getByTestId("member-belonging").textContent).toContain(`${BELONGING_RING_CAP} of ${BELONGING_RING_CAP + 3} tokens are drawn and listed, in address order.`);
    });
});
