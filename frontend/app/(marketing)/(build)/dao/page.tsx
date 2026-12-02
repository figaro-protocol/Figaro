import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";

// The third page of the (rewards) group, and the third of three concepts the
// docs hold apart: Designer Rewards owns THE PROGRAM (how usage becomes a
// reward), Tokenomics owns THE TOKEN (supply, who holds what), and this page
// owns THE BOOTSTRAP (what the treasury is for, how it earns, how it ends). Do
// NOT re-derive the counter here — the formula, the floor and the live-stake
// condition belong to the program page, pointed at once. Source of truth:
// docs/DAO.md.
//
// What holds the treasury — the operator account, its delegation, the caveat
// enforcers, the addresses — stays OUT of this page by the maintainer's
// decision and lives in docs/DAO.md, where a builder or an auditor reads it.
export const metadata: Metadata = withOg({
    title: "The DAO — Figaro",
    description:
        "Three hundred million florins, granted once and spent by human judgment: what the treasury is for, the three ways it can spend, why a clause earns nothing from the designers' reserve, and why it is allowed to run out.",
});

export default function Dao() {
    return (
        <>
            <MarketingHero
                title="Someone has to pay for what the network cannot pay for yet."
                lead={
                    <>
                        Figaro is a decentralized, permissionless protocol on which people, businesses, machines and software agents who do not know each other organize work and trade among themselves, with no one above them. Its own token, the florin, exists for Figaro&apos;s growth: a reserve rewards designers by how much their process designs are used, and the DAO spends a treasury on what that count cannot measure. The DAO holds three hundred million florins &mdash; three tenths of every florin there will ever be &mdash; granted once at genesis and spent by human judgment. It exists to bootstrap: to pay for the work a young network needs before enough trade runs through it to pay for that work itself. It is the deliberate opposite of the reward counter beside it, which judges nothing and rewards purely by use. And it is bounded twice over: it governs its own treasury and reaches nothing else, and when the treasury is spent it ends &mdash; unless a job remains and donations sustain it.
                    </>
                }
            />

            <MarketingSection title="A grant, not an income.">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The three hundred million is the treasury&apos;s from genesis &mdash; whole, no vesting, no unlock &mdash; and it is never minted again. It is not a share of anything and not a stream, and nothing on chain gives the treasury a share of the designers&apos; reserve. Once spent, it is spent.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    There are three ways to spend it, and nothing gates which. It can stand up a public-goods program &mdash; a grant, a bounty, a commons initiative &mdash; by ordinary transfer, decided and paid without a crowd, a round, or a matching formula anywhere in the loop. It can pay a third party for work done: design, an audit, anything an organization buys, an ordinary transfer on trust like any invoice. Or it can buy through the protocol as an ordinary bonded buyer &mdash; the treasury supplies an operator wallet that signs, since the Core accepts only a key&apos;s own signature &mdash; when the payment should be secured by the mechanism rather than trusted. All three are acts of judgment, case by case; the counter that rewards by measured activity lives at the designer-rewards tier, never here.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    That discretion is the entire point of having a human layer. The reserve that rewards <Link href="/rpgf" className="text-ink-heading font-medium hover:underline">designers</Link> refuses on principle to judge which contributions matter more than their use; a young network still needs someone willing to make exactly that judgment, and to be answerable for it.
                </p>
            </MarketingSection>

            <MarketingSection title="It governs its treasury, and nothing else.">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A vote here decides what the treasury pays for, and the voters are the treasury&apos;s own signers &mdash; the wallet is a multisig, and its signer set changes only by the signers&apos; own act. A florin carries no vote. The vote decides nothing about anyone&apos;s trade. The Core has no governance and never will &mdash; no ballot that reaches a bonded commitment. Nothing moves one but its buyer.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    The two are worth keeping apart because they are so often the same thing elsewhere. A body that governs a protocol can change the terms under you; a body that governs a wallet can only decide what that wallet buys. This one is the second kind, and no amount of agreement inside it converts into the first.
                </p>
            </MarketingSection>

            <MarketingSection title="A clause earns nothing from the reserve, the treasury's or anyone's.">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The registration plan of each network gives every reference clause, agreement and process design to the founder&apos;s wallet; the treasury is the designer of record of what it registers itself. A clause and a registered agreement earn nothing from the designers&apos; reserve, whoever registered them: the counter counts only process designs, and a resolved process is one use of the one process design its first order names.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Nothing about that is privileged. A trade&apos;s payment moves whole from the buyer to the seller, and the reward comes from the reserve set aside at genesis; no weight tilts the counter. A wallet that registers a process design &mdash; one of the treasury&apos;s included &mdash; is scored on the same terms as every other designer&apos;s, and the format fixes no designer&apos;s share. No parameter sizes that share, and there is nobody to lobby about it.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The provenance leaf, which says which registered agreement and which process design a process ran and so credits that process design&apos;s designer alone, earns nothing. It is a reserved leaf of the agreement format, written at checkout: not a clause and not a registration, so there is no designer for it to reward. It counts; it never earns.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    That is where the treasury&apos;s judgment does work the counter cannot: whoever develops clauses and agreements for others to compose earns nothing from the reserve for them, and the treasury may fund that work, case by case, by the three ways above. Anyone may out-design it on the same open registries, under their own wallet, on the same terms.
                </p>
            </MarketingSection>

            <MarketingSection title="It is allowed to run out." bottomPad="wide">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The DAO&apos;s life is its treasury: the 300 million granted once at genesis. When the florins run out, the DAO ends with them, unless a job remains and donations sustain it, the way any not-for-profit is sustained.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    That is the honest shape of a bootstrap. The reserve that rewards designers ends by the same logic: each half-year with a counted use releases a thirty-second of what is left, so each release is smaller than the last, and counting ends after the last of 256 half-year periods. Neither ending is a failure: both exist to carry the commons through the years when it cannot yet carry itself. Anything that continues past them continues on its own legs &mdash; including a successor program, which anyone may stand up and fund however they choose. The protocol is open, and nothing here holds a franchise on paying for the work built above it.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    Where the three hundred million sits among the rest of the supply is on <Link href="/tokenomics" className="text-ink-heading font-medium hover:underline">Tokenomics</Link>; the counter beside it, and the conditions any wallet must hold to be rewarded by it, are on <Link href="/rpgf" className="text-ink-heading font-medium hover:underline">Designer Rewards</Link>.
                </p>
            </MarketingSection>
        </>
    );
}
