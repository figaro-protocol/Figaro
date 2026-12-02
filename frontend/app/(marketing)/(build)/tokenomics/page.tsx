import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";

// This page owns THE TOKEN — what exists, who holds it, why — beside Rewards
// for designers, which owns THE PROGRAM (how usage becomes a reward), and The
// DAO, which owns THE BOOTSTRAP (what the treasury is for, how it earns, how
// it ends). Three concepts, three pages, the same split the docs hold. Do NOT
// re-derive the reward rule here: the count, the release, the seasoning and
// the live-stake conditions belong to the program page, pointed at once.
//
// The florin paragraph in "Four kinds of token" stays SEPARATE from the
// community- and designer-token paragraphs beside it — the same separation the
// home page keeps: the florin is a pure Schelling point, not
// one more community token, and merging them collapses that.
export const metadata: Metadata = withOg({
    title: "Tokenomics — Figaro",
    description:
        "The florin is Figaro's own token, kept apart from the tokens processes run in: a unit two strangers can converge on when they share no other. One billion at most, its list of minters closed by a one-way latch. 600 million is reserved for the designers of process designs, minted against counted use of their designs: each half-year with a counted use releases a thirty-second of the reserve left. The rest is held openly: 300 million the DAO treasury, 70 million the founder, 30 million supporters. The page also places the florin among the units a trade can be denominated in.",
});

export default function Tokenomics() {
    return (
        <>
            <MarketingHero
                title="One billion florins, and where every one of them sits."
                lead={
                    <>
                        Figaro is a decentralized, permissionless protocol on which people, businesses, machines and software agents who do not know each other organize work and trade among themselves, with no one above them. Their processes run in any ERC-20 token, and no trade requires or favors the florin. The florin is Figaro&apos;s own token, kept apart from those, and it exists for Figaro&apos;s growth: it rewards the designers whose process designs real trade runs. It is meant as a unit two strangers can converge on when they share no other. One billion is the cap, written into the token contract itself, and the ability to add a minter was given up in the same run that used it &mdash; nothing more will ever be created. Nine tenths point at the people who extend the network: 600 million reserved for whoever designs the process designs real trade runs, 300 million held by the DAO. The remaining tenth is held openly &mdash; 70 million the founder, 30 million supporters &mdash; and stated here rather than left to be found. Nothing on this page is sold, priced, or promised: no florin earns yield, no florin is taken from anyone, and no florin votes on anyone&apos;s trade.
                    </>
                }
            />

            <MarketingSection title="The supply is closed by a one-way latch.">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A florin can only come into existence through a registered minter, and every minter carries a cap of its own. Registration checks the sum of all caps against the billion before a single florin is minted, so the plan cannot be over-committed even in principle; each mint then checks the minter&apos;s own cap and the billion again.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Two minters are ever registered. The rewards contract, at exactly 600 million. And the deploying wallet, once, for the 400 million genesis distribution &mdash; after which renouncing is permanent: no further minter can be registered, and the deploying wallet can never mint again. Its own allowance is spent to the last florin in the same run. What remains is arithmetic anyone can redo from the chain: 400 million minted and closed, 600 million reachable only through the rewards contract&apos;s per-period claims, and no path to a billion-and-one.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    The residual worth stating: the cap and the latch are enforced by code, and the florin&apos;s contracts are decentralized and permissionless &mdash; a wrong smart contract is replaced by a new one the community moves to, never patched in place. The market stance below is a different kind of thing: a commitment, enforced by nothing.
                </p>
            </MarketingSection>

            <MarketingSection title="Who holds what, on what terms.">
                <div className="overflow-x-auto mb-5">
                    <table className="w-full text-sm text-left">
                        <thead>
                            <tr className="border-b border-default text-ink-heading">
                                <th scope="col" className="py-2 pr-4 font-semibold">Held by</th>
                                <th scope="col" className="py-2 pr-4 font-semibold">Share</th>
                                <th scope="col" className="py-2 pr-4 font-semibold">Florins</th>
                                <th scope="col" className="py-2 font-semibold">Terms</th>
                            </tr>
                        </thead>
                        <tbody className="text-ink-body">
                            <tr className="border-b border-default">
                                <td className="py-2 pr-4">Founder</td>
                                <td className="py-2 pr-4">7%</td>
                                <td className="py-2 pr-4">70,000,000</td>
                                <td className="py-2">Genesis mint: retroactive financing for the design work already done. No rights of any kind &mdash; no ownership interest, no influence, no vote, no claim on what others produce. No vesting, no lockup.</td>
                            </tr>
                            <tr className="border-b border-default">
                                <td className="py-2 pr-4">Supporters</td>
                                <td className="py-2 pr-4">3%</td>
                                <td className="py-2 pr-4">30,000,000</td>
                                <td className="py-2">Friends, family, early supporters. Genesis mint, given, not sold: no ownership interest, no influence, no claim on what others produce. No vesting, no lockup.</td>
                            </tr>
                            <tr className="border-b border-default">
                                <td className="py-2 pr-4">DAO</td>
                                <td className="py-2 pr-4">30%</td>
                                <td className="py-2 pr-4">300,000,000</td>
                                <td className="py-2">The treasury, spent by human judgment. Genesis mint, operational from the first block.</td>
                            </tr>
                            <tr>
                                <td className="py-2 pr-4">Designers of process designs</td>
                                <td className="py-2 pr-4">60%</td>
                                <td className="py-2 pr-4">600,000,000</td>
                                <td className="py-2">A reserve, not a holding: minted only against counted use of process designs; each half-year with a counted use releases a thirty-second of what is left.</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A florin is a Schelling point: a unit strangers converge on because others do, and nothing else. It carries no rights of any kind &mdash; no ownership interest in the protocol, no influence over it, no vote, and no claim on the value produced by the work of others. That is as true of the founder&apos;s and supporters&apos; florins as of any other. The founder&apos;s florins recognize design work done before the token existed; the supporters&apos; florins were given, not sold; nobody bought either, and every florin is worth something only if the network is used and designers keep adding clauses, agreements and process designs. What a florin is, and why it is not a security, is argued once, in <Link href="/papers/florin-schelling-point-token" className="text-ink-heading font-medium hover:underline">The Florin: A Schelling-Point Token Issued at Zero</Link>.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Nothing here was sold. There was no sale, no round, and no offer of any kind &mdash; the genesis holdings simply sit in their wallets, which is also why there is no vesting to describe. A vesting cliff exists to protect investors from founders walking away, and there are no investors; adding one would be theater, and it would recruit holders whose reason for holding is a schedule rather than agreement with what is being built.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    In place of a schedule there is a standing position, written permanently into the token&apos;s own text: neither the DAO treasury nor the founder will ever sell, buy, or provide liquidity for the florin on any market. The first price is a stranger&apos;s to name.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    Two residuals, stated rather than dressed. That stance is a commitment enforced by nothing on chain &mdash; its whole force is that a breach would be permanently legible beside the words. And it covers the founder&apos;s 70 million and the treasury&apos;s 300 million only: the supporters&apos; 30 million carries no such stance and is exposed as any holding is. What a florin is worth is a market question, answered by whoever trades one; this project makes no claim about it, and this page is not the place a claim about it will ever appear.
                </p>
            </MarketingSection>

            <MarketingSection title="Each half-year with use releases a thirty-second of what is left.">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The 600 million is not held by anyone waiting to be handed out. It is minted only when a designer claims a closed period&apos;s share against use the chain already holds. Use is counted over 256 half-year periods; each half-year with at least one counted use releases a thirty-second of the florins still in the reserve, the first 18,750,000, and a half-year with none releases nothing. Funding the network before there is evidence to measure is the treasury&apos;s job, not the counter&apos;s. The release itself, and how a share is worked out from a period&apos;s usage &mdash; the same rule for every process design, no weights, no categories, no per-wallet cap, and nothing taken from anyone to fund it; a clause and an agreement earn nothing from the reserve &mdash; is set out on <Link href="/rpgf" className="text-ink-heading hover:underline">Designer Rewards</Link>, which owns that mechanism; it is not restated here.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    Two limits belong beside the release. The reserve is fixed, and a release reads only what is left of it, never how much use there was, so a wallet manufacturing usage can never mint a florin that was not already reserved and never enlarges a release: it only dilutes the other shares of its period. And the releases shrink and end: each is a thirty-second of what is left, counting ends after the last period, and the part of the reserve never released is never minted &mdash; by design.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    That end is the shape of a bootstrap, not the lifespan of the commons. The reserve exists to get the shared graphs built while they are still too thin to pay for themselves; by the late periods, a designer&apos;s real income is the market their work carries &mdash; the process designs adopted, the data sold, the trade resolved through their terms. What continues past the last period continues on its own legs: the DAO&apos;s treasury has no clock and spends by judgment for as long as it lasts, donations arrive whenever anyone cares to make one, and nothing stops anyone &mdash; the DAO included &mdash; from standing up a successor rewards program of their own design, funded however they choose. What the treasury is for, how it earns, and how it ends is <Link href="/dao" className="text-ink-heading font-medium hover:underline">The DAO</Link>. The protocol is open, and this program holds no franchise on rewarding the work built above it.
                </p>
            </MarketingSection>

            <MarketingSection title="Four kinds of token meet in one trade.">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A trade is denominated in a single unit, fixed at the first signature and binding on every later link, so the parties have to agree on one. The ordinary answer is a unit recognized widely enough to make agreeing cheap &mdash; a stablecoin, or the network&apos;s own asset. Nothing about the mechanism prefers any of them: <Link href="/invariants" className="text-ink-heading font-medium hover:underline">the arithmetic compares a bond against a value</Link>, and any standard token quotes both.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A designer who publishes a process design may pin the unit every trade running it is denominated in &mdash; including a token of their own. Then every trade running their process design bonds in that token, and the designer carries the risk that buyers pass it by. A buyer who would rather not hold it picks a process design denominated in something they already do; the exit is one click.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A community&apos;s own token works on mutual recognition rather than on a reserve: it is worth something because its members treat it as worth something. Someone living far from that community can transact in it where they now are, and the trade runs in the community&apos;s own unit &mdash; with no remittance corridor, no correspondent bank, and no fiat pipeline, because the conversion into the trade&apos;s unit is an ordinary swap the participant performs for their own account before anything is bonded. What a regulator asks about is on the chain rather than asserted; how any particular jurisdiction then treats it is that jurisdiction&apos;s question, and not one the protocol answers.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The fourth thing is not a token at all. Which unit a party was willing to accept is public, so a seller who took a community&apos;s token where a stablecoin was on the table has done something legible &mdash; support you can check against the chain, not a claim in a brochure.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    The florin is the first kind and only the first kind: the pure case of a unit chosen because everyone expects everyone else to accept it. It is not a community&apos;s token and not a designer&apos;s moat. It carries no issuer, no redemption claim, no yield, and no path by which anyone is charged for it, and it is never required and never favored &mdash; no operation of the protocol denominates in it, and nothing anywhere is cheaper, faster, or better secured for choosing it. Strip all of that away and one use is left, which is the one it was built for: two strangers who share no other unit can still agree on this one, and choosing it says so out loud.
                </p>
            </MarketingSection>

            <MarketingSection title="Nobody pays for any of this." bottomPad="wide">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Nothing is taken anywhere in the Core &mdash; no skim on a payment, no charge for a registration, nothing minted when a trade resolves. The reserve was set aside at genesis, and no levy on trade fills it: no volume of trade adds a florin to it or brings one forward.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    What designing and selling do require is a live stake: tokens held against your registration, on the designer&apos;s side and the seller&apos;s side both, and use counts only while both stay live. The stake is returnable &mdash; withdraw it and your entry stops being surfaced and stops scoring at once, and the stake itself follows: a designer&apos;s right away, a seller&apos;s only after a cooldown fixed at deployment &mdash; so a fresh seller identity always costs parked-stake time before the last one&apos;s returns. That is the whole loop, and it runs the right way round: what you carry is a stake you can take back, and florins counted by how much your work is used; nothing is taken out of someone else&apos;s trade. And the stake is the base network&apos;s own token by design: it is the token the network&apos;s compute is bought with, the one every trade&apos;s gas is paid in. Three tokens, three jobs, never collapsed: the stake is the chain&apos;s own token, the bond is the trade&apos;s ERC-20, the reward is the florin.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    The earn path starts with one <Link href="/clauses" className="text-ink-heading font-medium hover:underline">clause</Link> &mdash; what one is, what its hash covers, and how to register it.
                </p>
            </MarketingSection>
        </>
    );
}
