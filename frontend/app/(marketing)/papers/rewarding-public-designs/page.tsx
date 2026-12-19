import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { PaperLayout, PaperSection, PaperRun, PaperScroll } from "@/components/papers/PaperLayout";
import { Math } from "@/components/papers/Math";

export const metadata: Metadata = withOg({
    title: "Rewarding Public Designs by Counted Use — Figaro",
    description:
        "A fixed reserve of florins is shared among the designers of process designs by one count: each seller of each resolved process. The paper states the rule, proves what no rule that reads only the chain can do, and says who answers a fabricated count: the people who read the counts.",
});

function FormalBlock({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="border-l-2 border-default pl-6 my-3 space-y-3">
            <p className="text-sm font-semibold text-ink-heading">{label}</p>
            {children}
        </div>
    );
}

function Proof({ children }: { children: React.ReactNode }) {
    return (
        <div className="my-3 space-y-3 text-ink-body">
            <p>
                <span className="italic text-ink-muted">Proof. </span>
                {children}
            </p>
        </div>
    );
}

export default function DesignerRewardsPaper() {
    return (
        <PaperLayout slug="rewarding-public-designs"
            title="Rewarding Public Designs by Counted Use"
            subtitle="What a Rule Can Count, and What Only People Can Judge"
            author="Figaro"
            date="December 2026"
            watermark="Figaro Protocol · Preprint"
            abstract={
                <>
                    <p>
                        A published design that anyone may use earns its designer nothing, so such designs are under-provided. Retroactive funding answers by rewarding a design after its use is known, and leaves a body of people to judge which use was worth rewarding. We describe a rule that leaves out the body. The Figaro protocol reserves 600 million florins for the designers of process designs. Each half-year with a counted use releases a thirty-second of what is left, shared among the designs by one count: each seller of each resolved process. The count is taken from the chain&rsquo;s own state, so nobody reports it and nobody disputes it.
                    </p>
                    <p>
                        The rule has a limit, and we prove it. A process through which nothing passed can leave the same record as a real one, so no rule that reads only the chain can pay one and refuse the other. A floor, a ceiling, or a weight does not remove the limit: each rests on a guess, or on someone&rsquo;s judgment of which work deserves more. A fee on each count stops fabrication only when the traders pay in at least what the designers receive, and the reward is then no subsidy. What remains is not arithmetic. Every count is public before any florin it earns exists, and a florin is worth what strangers who choose to hold it give for it. A fabricator is paid in an asset whose worth rests on the people who can read what it did. That answer is social, and it is incomplete: we state the cases in which a fabricator still gains.
                    </p>
                </>
            }
            references={
                <>
                    <li>Buterin, Vitalik, Zo&euml; Hitzig, and E. Glen Weyl. 2019. &ldquo;A Flexible Design for Funding Public Goods.&rdquo; <em>Management Science</em> 65 (11): 5171&ndash;5187. https://doi.org/10.1287/mnsc.2019.3337.</li>
                    <li>Douceur, John R. 2002. &ldquo;The Sybil Attack.&rdquo; In <em>Peer-to-Peer Systems (IPTPS 2002)</em>, edited by Peter Druschel, Frans Kaashoek, and Antony Rowstron, 251&ndash;260. Lecture Notes in Computer Science 2429. Berlin: Springer. https://doi.org/10.1007/3-540-45748-8_24.</li>
                    <li>Figaro. 2026a. &ldquo;Asymmetric Bonding and Buyer Dominance: Two Composing Mechanisms for N-Party Coordination Among Strangers.&rdquo; Preprint. Accessed December 19, 2026. https://figaroprotocol.com/papers/asymmetric-bonding/.</li>
                    <li>Figaro. 2026b. &ldquo;The Florin: A Schelling-Point Token Issued at Zero: From Howey to Sufficiently Decentralized to a Focal Point.&rdquo; Preprint. Accessed December 19, 2026. https://figaroprotocol.com/papers/florin-schelling-point-token/.</li>
                    <li>Kalodner, Harry, Steven Goldfeder, Xiaoqi Chen, S. Matthew Weinberg, and Edward W. Felten. 2018. &ldquo;Arbitrum: Scalable, Private Smart Contracts.&rdquo; In <em>Proceedings of the 27th USENIX Security Symposium (USENIX Security 18)</em>, 1353&ndash;1370. Baltimore, MD: USENIX Association. Accessed October 27, 2026. https://www.usenix.org/conference/usenixsecurity18/presentation/kalodner.</li>
                    <li>La Morgia, Massimo, Alessandro Mei, Alberto Maria Mongardini, and Eugenio Nerio Nemmi. 2022. &ldquo;A Game of NFTs: Characterizing NFT Wash Trading in the Ethereum Blockchain.&rdquo; Preprint, arXiv:2212.01225. Accessed December 19, 2026. https://arxiv.org/abs/2212.01225.</li>
                    <li>Nakamoto, Satoshi. 2008. &ldquo;Bitcoin: A Peer-to-Peer Electronic Cash System.&rdquo; White paper. Accessed October 20, 2026. https://bitcoin.org/bitcoin.pdf.</li>
                    <li>Optimism. 2021. &ldquo;Retroactive Public Goods Funding.&rdquo; <em>Optimism PBC Blog</em> (Medium), July 20, 2021. Accessed September 5, 2026. https://medium.com/ethereum-optimism/retroactive-public-goods-funding-33c9b7d00f0c.</li>
                    <li>Samuelson, Paul A. 1954. &ldquo;The Pure Theory of Public Expenditure.&rdquo; <em>Review of Economics and Statistics</em> 36 (4): 387&ndash;389. https://doi.org/10.2307/1925895.</li>
                    <li>Schelling, Thomas C. 1960. <em>The Strategy of Conflict</em>. Cambridge, MA: Harvard University Press.</li>
                </>
            }
        >
            <PaperSection title="1. Introduction">
                <p>
                    Figaro is a public protocol for trade between strangers. A <em>process</em> is one buyer&rsquo;s trade with one or more sellers. The terms it runs on are written beforehand: a <em>clause</em> is one reusable term, an <em>agreement</em> is the clauses between one buyer and one seller, and a <em>process design</em> is agreements composed into one reusable whole. A <em>designer</em> publishes a process design, sellers bind to it, and buyers select it. Each time a buyer does, a process runs from the design.
                </p>
                <p>
                    A published process design is a public good in the strict sense (Samuelson 1954). One process run from it leaves it whole for the next, and nobody can be kept from running it. The protocol charges nothing for its use. A designer whose design a hundred strangers run therefore receives nothing from the protocol for having published it, and goods of that kind are under-provided.
                </p>
                <p>
                    Retroactive funding rewards such work after its use is known, on the ground that what was useful is easier to judge than what will be (Optimism 2021). The proposal gives that judgment to a <em>results oracle</em>, a body that decides which work deserved it. A protocol that is meant to run with no one above it cannot give a body that power over its own token&rsquo;s issuance without becoming something else. This paper asks how much of the oracle&rsquo;s work a fixed rule can do, and what becomes of the rest.
                </p>
                <PaperRun title="Claim.">
                    A fixed reserve can be shared among designers by a count the chain takes from its own state, with no one to apply to, no one&rsquo;s word to take, and nothing to dispute. No such rule can tell a real use from a fabricated one, whatever its formula. What answers a fabricated count is therefore not in the rule: it is the people who read the public counts and decide which design to run and which asset to hold.
                </PaperRun>
                <PaperRun title="What would refute it.">
                    The first part is false if some party can make a count the chain&rsquo;s state does not support, or alter one already made, or can change the rule after it is put on chain. The second is false if a rule is exhibited that reads only the chain and refuses a fabricated process that left the same record as a real one. The third is a judgment about people. It would be undermined by evidence that holders who can read the counts of a token reward ignore them, and Section 6 reports evidence that comes close.
                </PaperRun>
                <PaperRun title="Organization.">
                    Section 2 says what is counted, Section 3 how the reserve is shared, and Section 4 why the count needs no one&rsquo;s word. Section 5 proves what no rule of this kind can do. Section 6 says what a fabricated count earns, and Section 7 who answers it. Section 8 states the limits, and Section 9 concludes.
                </PaperRun>
            </PaperSection>

            <PaperSection title="2. What Is Counted">
                <p>
                    Two operations make a trade. At <em>commit</em>, the buyer and one seller sign an <em>order</em> and each locks a bond; a process holds one order for each commitment. At <em>resolve</em>, which only the buyer can call, every seller of the process is paid and every bond is refunded at once. Keeping their word is then each party&rsquo;s best reply, by two Nash equilibria, one between the buyer and each seller and one among the sellers, for parties beyond each other&rsquo;s coercive reach. They are proved elsewhere (Figaro 2026a), and nothing below depends on the proof. What matters here is what a resolution leaves behind: the chain&rsquo;s state records that the order is resolved, and the order&rsquo;s identity fixes the agreement both parties signed.
                </p>
                <PaperRun title="One process, one process design.">
                    The agreement of a process&rsquo;s first order can carry one entry that is not a term: the name of the process design the process was run from. The buyer and the first seller sign it with the rest of the agreement. The first count of a process proves that entry against the signed agreement, and the process then belongs to that design for good. A first order with no such entry credits nobody.
                </PaperRun>
                <PaperRun title="One count for each seller.">
                    Each seller of a resolved process is one count of its process design, once ever. A process with three sellers is three counts, and one seller in three processes is three counts. Nothing else enters: not the payment, not the token, not how many different sellers took part.
                </PaperRun>
                <PaperRun title="Who can be counted.">
                    A seller counts only while it holds a live stake in the registry of members. A process design counts only while its designer&rsquo;s stake on it stands in the registry of designs. Each stake must have stood for a <em>seasoning time</em>, ninety days, before the first count. A stake is tokens of the chain&rsquo;s own currency, locked to register and reclaimable whole. The buyer needs none.
                </PaperRun>
                <PaperRun title="Why only process designs.">
                    A buyer buys one process, and a process is one run of one design. If each clause and agreement inside it counted too, one fabricated process would be many counts, and the cheapest way to earn would be to register one more key. A designer chooses the clauses and agreements it composes and earns when the whole is run. Whoever writes clauses for others to compose can be funded by the judgment of the protocol&rsquo;s treasury, the DAO, which holds its own florins and is no part of this rule.
                </PaperRun>
            </PaperSection>

            <PaperSection title="3. How the Reserve Is Shared">
                <p>
                    Time is cut into 256 periods of half a year. A count lands in the period open when it is made, and a process belongs whole to the period in which its first seller was counted. Write <Math>{"R"}</Math> for the reserve, 600 million florins; <Math>{"U_p"}</Math> for what earlier periods have released when period <Math>{"p"}</Math> closes; <Math>{"t_p(a)"}</Math> for the counts of process design <Math>{"a"}</Math> in the period; and <Math>{"T_p"}</Math> for the counts of all of them. The period releases
                </p>
                <PaperScroll className="my-3">
                    <Math display>{"A_p \\;=\\; \\begin{cases} (R - U_p)/32, & T_p > 0,\\\\[4pt] 0, & T_p = 0,\\end{cases} \\qquad \\text{and design } a \\text{ receives } \\; A_p\\,\\frac{t_p(a)}{T_p}."}</Math>
                </PaperScroll>
                <p>
                    The first period with a count releases 18.75 million florins, and each later one a thirty-second less than the one before. After <Math>{"m"}</Math> periods with counts, <Math>{"R\\,(31/32)^m"}</Math> florins are left, so the reserve is never released whole.
                </p>
                <p>
                    Three properties follow from the formula. The release reads whether there was use and never how much, so no amount of trade, real or fabricated, enlarges it. The share reads only counts, so a designer gains nothing by splitting one design into two or joining two into one. And every count lowers the share of every other count in its period, so the florins one count earns, <Math>{"A_p/T_p"}</Math>, fall as use grows.
                </p>
                <PaperRun title="Claiming.">
                    Once a period has closed, its counts cannot move. A designer then claims its share, with no deadline. To claim, it must be the wallet that first registered the design, and its stake on that design and its stake as a member must both be live. A designer that takes back its stake on a design gives up every share of it not yet claimed, and the design can never be registered again. Without that rule, a stake could be recovered while the registration it prices still earned.
                </PaperRun>
                <PaperRun title="What cannot change.">
                    The reserve, the fraction, the periods, and the seasoning time are fixed when the rule is put on chain. No one can adjust, pause, or end it, and no one approves a claim. A share forfeited, the remainder of each rounding, and what is left after the last period are never minted.
                </PaperRun>
            </PaperSection>

            <PaperSection title="4. Counted from State, Never Reported">
                <p>
                    A count is worth trusting here because no one is asked to make a statement about the past. That was a choice between two designs.
                </p>
                <p>
                    On the chain this protocol runs on, a contract can read present state and cannot read past events. Suppose use were added up later from those events. The sum would have to be computed off the chain and then reported to it. A report can be false, so the reporter must lock a bond; a bond deters only if someone can challenge the report; and a challenge needs a forum to decide it. This is the pattern of optimistic systems, sound on its own terms, and safe while at least one honest party watches every report (Kalodner et al. 2018). A cryptographic proof that the sum was computed correctly does not avoid it by itself: the proof must also show that the events it was given are the chain&rsquo;s own, and all of them.
                </p>
                <p>
                    The rule takes the other design. A count is a call, made after the process resolves and while a period is open, that names an order. The contract checks for itself that the order is resolved, that the stakes are live and seasoned, and, for a first order, that the signed agreement names the design. Anyone may send the call, since nothing depends on who does. It is separate from the resolution, so a count that is refused undoes no trade. A process resolved in a batch is counted the same way, with a validity proof standing in for the contract&rsquo;s own reading of the order.
                </p>
                <p>
                    Nothing is reported, so nothing is bonded, challenged, or decided. The price is that counting must be current: a resolution nobody counts earns nothing, and the first order&rsquo;s proof has to come from someone who holds the signed agreement.
                </p>
            </PaperSection>

            <PaperSection title="5. What No Such Rule Can Do">
                <p>
                    The chain records that a buyer resolved. It does not record whether anything was delivered, because delivery happens elsewhere. One person holding a buyer&rsquo;s wallet and a staked seller&rsquo;s wallet can commit an order between them, resolve it, and be counted, with nothing having passed between anyone. We call such a process <em>fabricated</em>.
                </p>
                <p>
                    Bitcoin does not have this problem. What its miners are rewarded for is a computation, and every node can check the result (Nakamoto 2008). What a process design is rewarded for is trade, which no node can see. The difference is in what is rewarded, not in the care with which a rule is written.
                </p>
                <FormalBlock label="Proposition 1 (A rule that reads only the chain pays a fabricated count as it pays a real one).">
                    <p>
                        Let a rule be any function of the chain&rsquo;s state and history that does not depend on which names the wallets carry. Suppose a real process and a fabricated one leave the same record except for the names of their wallets. Then the rule pays the same for both.
                    </p>
                </FormalBlock>
                <Proof>
                    Exchange the names of the wallets in the two records. The record of the real process becomes that of the fabricated one, and by hypothesis the rule&rsquo;s output does not change. <Math>{"\\square"}</Math>
                </Proof>
                <p>
                    The content is in the supposition, and it can be met. Every entry in the record is something a fabricator&rsquo;s own wallets can produce: signatures, bonds, a resolution, a stake that has stood for ninety days. A rule could favor wallets by name, but someone would have to write the list, and that is the oracle again. It could demand more of the record, such as an attestation, a longer history, or a larger bond. Each demand raises what a fabrication costs and none makes it impossible, since whatever a stranger can produce, one person posing as a stranger can produce too. This is the Sybil attack in its general form (Douceur 2002). Quadratic funding meets the same wall, and its authors discuss the collusion and false identities their formula cannot exclude (Buterin, Hitzig, and Weyl 2019).
                </p>
                <p>
                    If fabrication cannot be refused, can it at least be made not to pay? Write <Math>{"v"}</Math> for what a florin is worth, <Math>{"\\kappa"}</Math> for what one more fabricated count costs its maker, mostly the gas of its transactions, and <Math>{"k"}</Math> for what it cost a designer to make a design. Let a rule pay <Math>{"q(u)"}</Math> florins for <Math>{"u"}</Math> counts.
                </p>
                <FormalBlock label="Proposition 2 (Safety waits for use).">
                    <p>
                        If fabricating <Math>{"u"}</Math> counts does not pay, and the reward for <Math>{"u"}</Math> counts covers the cost of making the design, then <Math>{"u \\ge k/\\kappa"}</Math>.
                    </p>
                </FormalBlock>
                <Proof>
                    Fabrication does not pay when <Math>{"v\\,q(u) \\le \\kappa u"}</Math>, and the reward covers the design when <Math>{"v\\,q(u) \\ge k"}</Math>. Together, <Math>{"k \\le \\kappa u"}</Math>. <Math>{"\\square"}</Math>
                </Proof>
                <p>
                    A rule of counts can therefore be safe and sufficient at once only for a design that already has enough use. It cannot be both for a design&rsquo;s beginning. Paying for a beginning takes someone&rsquo;s judgment that the work is good, which is what a grant is. How much this matters depends on <Math>{"k"}</Math>. Where a design is made with a software agent, and tried on a test network before it is published, <Math>{"k"}</Math> is small.
                </p>
                <PaperRun title="Why there is no ceiling, floor, or weight.">
                    A ceiling on what one count earns is the natural repair: set it so that a count earns no more than <Math>{"\\kappa"}</Math>. But <Math>{"\\kappa"}</Math> is paid in the chain&rsquo;s currency and the reward in florins, so the ceiling needs <Math>{"v"}</Math>, which nobody knows when the rule is fixed and which no contract can read for itself afterward. A floor, below which a design earns nothing, has a fabricator make a few more counts and turns away the small real design. A weight for one kind of design over another is a judgment about which work deserves more, kept in a number. Each of these would be a guess or an oracle, and the rule has neither.
                </PaperRun>
            </PaperSection>

            <PaperSection title="6. What a Fabricated Count Earns">
                <p>
                    Let others have <Math>{"h"}</Math> counts in a period and a fabricator add <Math>{"f"}</Math>. It receives <Math>{"A\\,f/(f+h)"}</Math> florins and spends <Math>{"\\kappa f"}</Math>, so it gains when
                </p>
                <PaperScroll className="my-3">
                    <Math display>{"v\\,A\\,\\frac{f}{f+h} \\;>\\; \\kappa f \\qquad\\Longleftrightarrow\\qquad f + h \\;<\\; \\frac{v\\,A}{\\kappa}\\,."}</Math>
                </PaperScroll>
                <p>
                    The stakes and the waiting time cost the fabricator something as well, and leaving them out favors it. A stake prices a wallet, never a count: one staked seller can stand in any number of fabricated processes.
                </p>
                <p>
                    The inequality says two things plainly. As long as florins are worth something and counts are few, fabricating pays. It stops paying once the period&rsquo;s counts, whoever made them, pass <Math>{"vA/\\kappa"}</Math>. What the rule does guarantee is that a fabricator never enlarges a release: in a period with other use it takes a share of an amount fixed beforehand, and in a period with none it can set off that period&rsquo;s release, a thirty-second of what is left, and no more.
                </p>
                <PaperRun title="Why there is no fee.">
                    A fee is the one term that could close the gap, because it raises what a count costs. Let each count cost <Math>{"x"}</Math> florins, and leave the gas out.
                </PaperRun>
                <FormalBlock label="Proposition 3 (A fee that stops fabrication pays for the whole release).">
                    <p>
                        Fabricating gains nothing exactly when <Math>{"A \\le x\\,(f + h)"}</Math>: when the fees of the period are at least equal to its release.
                    </p>
                </FormalBlock>
                <Proof>
                    The fabricator receives <Math>{"A\\,f/(f+h)"}</Math> florins and pays <Math>{"x f"}</Math>. It gains nothing when the first is at most the second. Divide both by <Math>{"f"}</Math> and multiply by <Math>{"f+h"}</Math>. <Math>{"\\square"}</Math>
                </Proof>
                <p>
                    A fee that works therefore takes from those who trade at least what it gives to those who design. The reward is then no subsidy, and the fee for each count is highest when counts are few, which is when the protocol most needs them. A smaller fee only moves the point at which fabrication stops paying. Nor is there a good token to charge it in. In florins, the florin&rsquo;s worth drops out of the comparison, but every trader must hold one more token, and the fee grows dearer whenever the florin does. In the chain&rsquo;s own currency, the fee has to be set against <Math>{"v"}</Math>, which no contract knows. In the token of the trade, a fabricator pays in a token it made itself. And a fee on counted trades alone is avoided by leaving the design unnamed, which takes the count from an honest designer. The rule charges nothing.
                </p>
                <PaperRun title="Two ends.">
                    Everything else turns on <Math>{"v"}</Math>, and <Math>{"v"}</Math> is not a constant. The florin gives its holder no vote, no yield, and no claim on revenue, and the protocol requires it nowhere. It is worth something if strangers recognize it and choose to hold it (Figaro 2026b; Schelling 1960), or if a designer has made it the token of a process people want to run. Where fabricated counts are nearly all there is, a fabricator takes nearly the whole release, in a token with no real trade behind it and so little reason for a stranger to want it. Its florins may be many and worth nothing. Where real counts are nearly all there is, florins may be worth something, and the fabricator&rsquo;s share is small: the fraction <Math>{"f/(f+h)"}</Math>.
                </PaperRun>
                <PaperRun title="The middle.">
                    Between the two ends a fabricator can gain, and there is evidence that it happens elsewhere. Some marketplaces for digital collectibles paid their traders in the marketplace&rsquo;s own token, each day, in proportion to each trader&rsquo;s part of that day&rsquo;s volume. That is the share rule of Section 3, with volume in the place of sellers served. La Morgia et al. (2022) studied the trades made only to collect those rewards. More than 80 percent of the operations ended in a gain, and on one marketplace the successful ones gained about one million dollars on average. Those fabricators were not left with worthless tokens, because other people would still exchange something for them.
                </PaperRun>
                <p>
                    We take this as the strongest objection to what follows, and the rule does not defeat it. It does change what a buyer can know. Each count here is a public event, made under wallets and a design that have stood registered for ninety days. No florin for a period can be minted until the period has closed and its counts are final. So the whole record of what a florin was minted for is public before that florin exists. Whoever then buys it can know. Whether they look is up to them, and a fabricator that sells before they do passes its loss to them.
                </p>
            </PaperSection>

            <PaperSection title="7. The Answer Is Social">
                <p>
                    A results oracle concentrates one judgment in one body: was this use real, and was it worth rewarding? The rule does not make that judgment. It does not abolish it either. The judgment is spread among people who each make it for their own reasons, with their own assets, and who can all see the same record. We call them together the <em>social layer</em>, and there are three kinds.
                </p>
                <PaperRun title="Those who trade.">
                    A seller decides which process designs to bind to, and a buyer which to select. Fabricated counts bring a design no seller and no buyer. A designer whose design is fabricated has florins and no market; one whose design is used has a market, and florins beside it.
                </PaperRun>
                <PaperRun title="Those who hold.">
                    Whoever holds or accepts a florin decides what it is worth to them, and can read what it was minted for. Florins minted against nothing weigh on all florins alike, the fabricator&rsquo;s own among them, so the more it fabricates, the more it holds of an asset it is harming.
                </PaperRun>
                <PaperRun title="Those who grant.">
                    The DAO&rsquo;s signers spend its treasury by judgment. They can fund a design before anyone has used it, which Proposition 2 shows no count can safely do, and can fund clauses, tools, and review, which the count leaves out. They cannot touch the reserve or the rule. If they judge badly, they waste their own treasury and nothing else.
                </PaperRun>
                <p>
                    A designer may also make the florin the token of a design, so that every process run from it is paid and bonded in florins. The florin is then useful to whoever wants that process. This too is settled by people: the same terms can be published in another token, and the parties choose. A protocol that required the florin would take that choice away, and with it the only evidence that anyone wanted the florin.
                </p>
                <p>
                    Is this only a way of saying that the problem is unsolved? In one sense, yes. Proposition 1 says it has no solution of the kind usually looked for, and a design that claimed one would be mistaken. What can be designed is who judges, with what information, and at whose expense. Here anyone may judge, the record is the same for all, and each bears the cost of being wrong.
                </p>
            </PaperSection>

            <PaperSection title="8. Scope and Limits">
                <p>
                    The argument is for a reward on use that leaves a record and on value that does not. Where what is rewarded can be checked by computation, Proposition 1 does not bite and a rule can do more.
                </p>
                <ul className="space-y-2 list-disc pl-6 text-sm">
                    <li><span className="font-semibold text-ink-heading">The count is not a measure of value.</span> It says how many sellers were served, not how well or how much it mattered. Two designs with equal counts earn the same.</li>
                    <li><span className="font-semibold text-ink-heading">The parties choose the name.</span> The count proves that a first order named a design, not that the process ran on that design&rsquo;s terms. A buyer and a first seller can agree to name another, and real trade is then credited to the wrong designer.</li>
                    <li><span className="font-semibold text-ink-heading">A thin period pays in full.</span> In a half-year with few counts, a few designs share the whole release. A rule that held it back would have to tell a thin real period from a fabricated one.</li>
                    <li><span className="font-semibold text-ink-heading">The worth of a florin is not predicted.</span> Section 6 says what follows at each end. It does not say where in between the florin will be, and no theorem here does.</li>
                    <li><span className="font-semibold text-ink-heading">Nothing has been observed.</span> The rule has not yet run with real use. How its designers, traders, and holders behave is a question for evidence the chain will keep.</li>
                </ul>
            </PaperSection>

            <PaperSection title="9. Conclusion">
                <p>
                    Retroactive funding joins two tasks: establishing what was used, and judging what that use was worth. A rule can do the first completely when it counts from the chain&rsquo;s own state, so that no one reports, disputes, or approves anything. It cannot do the second at all, because the thing to be judged never reaches the chain. Adding terms to the formula moves the limit and hides it. Figaro&rsquo;s rule stops where the arithmetic stops. It counts each seller of each resolved process, shares a release that no amount of use can enlarge, and publishes every count before it pays. The rest is left to the people who trade, hold, and grant, because the decision was always theirs.
                </p>
            </PaperSection>
        </PaperLayout>
    );
}
