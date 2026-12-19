import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { PaperLayout, PaperSection, PaperRun, PaperRemark } from "@/components/papers/PaperLayout";
import { Math } from "@/components/papers/Math";

export const metadata: Metadata = withOg({
    title: "The Coercion Variable — Figaro",
    description:
        "Bonds the parties lock at consent make priceable, bilateral, voluntary promises good before the trade, and the only decision left after consent is the buyer's resolution, made against its own locked bond. Coercion thereby becomes a variable, and between parties beyond each other's coercive reach the mechanism exercises neither of its components. Performance is each party's best reply to the others' plans, and a withheld bond stays locked and reaches no one. Remoteness is assumed because, within reach, coercion can replace the bond.",
});

export default function CoercionVariablePaper() {
    return (
        <PaperLayout slug="coercion-variable"
            title="The Coercion Variable"
            subtitle="On the Boundary Between What the Sovereign Must Do and What the Bond Can Do"
            author="Figaro"
            date="April 2026"
            watermark="Figaro Protocol · Preprint"
            abstract={
                <>
                    <p>
                        Coercion is a variable, not a constant. In priceable, bilateral, voluntary commerce between parties beyond each other&rsquo;s coercive reach, bonds locked at consent exercise neither coercion&rsquo;s forcing component nor its authority component, and performance is each party&rsquo;s best reply to the others&rsquo; plans. The question of legitimate coercion is therefore vacated there, and it keeps its full urgency over a smaller domain. From Austin and Hobbes through Weber and Hart, the dominant tradition of legal philosophy has paired law&rsquo;s texts with a coercive apparatus that compels performance or punishes breach. We examine a mechanism that, without any such apparatus, makes a bilateral commercial promise good before the trade. Each party locks a bond at the moment of consent: the buyer locks twice the payment, and each seller locks twice the value accumulated through its order.
                    </p>
                    <p>
                        Only the buyer can resolve, and resolution pays every seller and refunds every bond at once; until then every bond stays locked, without timeout. Even when credited with whatever it retains, a seller that holds out is worse off than one that performs. Performing is therefore each seller&rsquo;s best reply to the buyer&rsquo;s plan to resolve once performance has occurred and not before, while its co-sellers perform. After performance, resolving is the buyer&rsquo;s best reply, and this requires no assumption about the seller.
                    </p>
                    <p>
                        The mechanism is a pre-commitment structure in Elster&rsquo;s sense, and on Nozick&rsquo;s baseline test its bonds are offers, not threats. A withheld bond stays locked and reaches no one. Remoteness is assumed because, within reach, coercion can replace the bond. Criminal harm, externalities, public goods, status, rights, and defense stay with the sovereign.
                    </p>
                </>
            }
            references={
                <>
                    <li>Austin, John. 1832. <em>The Province of Jurisprudence Determined</em>. London: John Murray. Accessed December 10, 2026. https://www.koeblergerhard.de/Fontes/AustinJohnTheprovinceofjurisprudencedetermined1832.pdf.</li>
                    <li>Elster, Jon. 1979. <em>Ulysses and the Sirens: Studies in Rationality and Irrationality</em>. Cambridge: Cambridge University Press.</li>
                    <li>Figaro. 2026. &ldquo;Asymmetric Bonding and Buyer Dominance: Two Composing Mechanisms for N-Party Coordination Among Strangers.&rdquo; Preprint. Accessed October 18, 2026. https://figaroprotocol.com/papers/asymmetric-bonding/.</li>
                    <li>Hart, H. L. A. 1961. <em>The Concept of Law</em>. Oxford: Clarendon Press.</li>
                    <li>Hobbes, Thomas. 1651. <em>Leviathan, or The Matter, Forme, and Power of a Common-Wealth Ecclesiasticall and Civill</em>. London: Andrew Crooke. Project Gutenberg. Accessed December 10, 2026. https://www.gutenberg.org/files/3207/3207-h/3207-h.htm.</li>
                    <li>Nakamoto, Satoshi, aceat64, and ribuck. 2010. &ldquo;Escrow.&rdquo; Forum thread, <em>Bitcointalk</em>, topic 750, August 7&ndash;11, 2010: messages 8140 (Nakamoto, August 7), 8213 (aceat64, August 8), 8734 and 8742 (ribuck, August 11). Accessed October 18, 2026. https://bitcointalk.org/index.php?topic=750.0.</li>
                    <li>Nozick, Robert. 1969. &ldquo;Coercion.&rdquo; In <em>Philosophy, Science, and Method: Essays in Honor of Ernest Nagel</em>, edited by Sidney Morgenbesser, Patrick Suppes, and Morton White, 440&ndash;472. New York: St. Martin&rsquo;s Press.</li>
                    <li>Olson, Mancur. 1965. <em>The Logic of Collective Action: Public Goods and the Theory of Groups</em>. Cambridge, MA: Harvard University Press. https://doi.org/10.4159/9780674041660.</li>
                    <li>Pettit, Philip. 1997. <em>Republicanism: A Theory of Freedom and Government</em>. Oxford: Clarendon Press.</li>
                    <li>Pettit, Philip. 2012. <em>On the People&rsquo;s Terms: A Republican Theory and Model of Democracy</em>. Cambridge: Cambridge University Press. https://doi.org/10.1017/CBO9781139017428.</li>
                    <li>Schmitt, Carl. (1922) 1985. <em>Political Theology: Four Chapters on the Concept of Sovereignty</em>. Translated by George Schwab. Cambridge, MA: MIT Press.</li>
                    <li>Solidity Team. 2015. &ldquo;Safe Remote Purchase.&rdquo; In <em>Solidity Documentation</em>, &ldquo;Solidity by Example.&rdquo; Version 0.8.26. Accessed October 18, 2026. https://docs.soliditylang.org/en/v0.8.26/solidity-by-example.html#safe-remote-purchase.</li>
                    <li>Stigler, George J. 1971. &ldquo;The Theory of Economic Regulation.&rdquo; <em>Bell Journal of Economics and Management Science</em> 2 (1): 3&ndash;21. https://doi.org/10.2307/3003160.</li>
                    <li>Szabo, Nick. 1997. &ldquo;Formalizing and Securing Relationships on Public Networks.&rdquo; <em>First Monday</em> 2 (9). https://doi.org/10.5210/fm.v2i9.548.</li>
                    <li>Weber, Max. (1919) 1946. &ldquo;Politics as a Vocation.&rdquo; In <em>From Max Weber: Essays in Sociology</em>, translated and edited by H. H. Gerth and C. Wright Mills, 77&ndash;128. New York: Oxford University Press.</li>
                    <li>Weber, Max. (1922) 1978. <em>Economy and Society: An Outline of Interpretive Sociology</em>. Edited by Guenther Roth and Claus Wittich. Berkeley: University of California Press.</li>
                    <li>Werbach, Kevin, and Nicolas Cornell. 2017. &ldquo;Contracts Ex Machina.&rdquo; <em>Duke Law Journal</em> 67 (2): 313&ndash;382. https://scholarship.law.duke.edu/dlj/vol67/iss2/2/.</li>
                    <li>Williamson, Oliver E. 1983. &ldquo;Credible Commitments: Using Hostages to Support Exchange.&rdquo; <em>American Economic Review</em> 73 (4): 519&ndash;540. https://www.jstor.org/stable/1816557.</li>
                    <li>Williamson, Oliver E. 1985. <em>The Economic Institutions of Capitalism</em>. New York: Free Press.</li>
                </>
            }
        >
            <PaperSection title="1. Introduction">
                <p>
                    Consider a seller and a buyer who have never met, in two jurisdictions whose courts do not recognize each other&rsquo;s judgments. The buyer will pay <Math>{"P"}</Math> for goods the seller ships. Neither can sue the other at a cost below <Math>{"P"}</Math>, neither knows the other&rsquo;s history, and neither will trade with the other again. On the dominant tradition&rsquo;s account, from Hobbes on (Section 3), this promise is unenforceable.
                </p>
                <PaperRun title="The claim.">
                    Coercion is a variable, not a constant. In priceable, bilateral, voluntary commerce between parties beyond each other&rsquo;s coercive reach, bonds locked at consent exercise neither coercion&rsquo;s forcing component nor its authority component, and performance is each party&rsquo;s best reply to the others&rsquo; plans. The question of legitimate coercion is therefore vacated there, and it keeps its full urgency over a smaller domain.
                </PaperRun>
                <p>
                    The claim moves past a tradition that reads law as texts paired with a coercive apparatus. The apparatus compels performance when a party would not otherwise perform, and it punishes breach to deter the next one. Its ground is the sovereign&rsquo;s monopoly on legitimate violence within a territory (Weber [1919] 1946). The apparatus&rsquo;s standing capacity does this work even when it is never invoked, because the threat of enforcement is what makes the texts effective. A closer precedent is the argument that contracts executed as code take over work that enforcement does (Szabo 1997), which Werbach and Cornell (2017) examine and answer: contract law keeps its remedial role. The claim adds two things to that argument: Weber&rsquo;s decomposition of coercion, under which bonds locked at consent exercise neither power nor authority, and the consequence that the question of legitimate coercion is vacated in that domain rather than answered. Section 2 states the mechanism, which makes the promise above good before the trade, in the slice the argument uses.
                </p>
                <PaperRun title="What the argument rests on.">
                    The argument rests on ten premises. The first two state the mechanism. (1) At commit the buyer locks twice the payment <Math>{"P"}</Math> and each seller twice the cumulative value <Math>{"G"}</Math> through its order. Both parties&rsquo; signatures fix this schedule. Only the buyer resolves, and one resolution pays every seller and refunds every bond, or resolves nothing. Until then every bond stays locked and no clock runs (Figaro 2026, Definitions 1, 2, 4, 5, and 6; Corollary 1). (2) A party&rsquo;s payoff counts the amounts that the bonds and payments move, and it credits whatever the party retains off the chain at the value the parties signed. A seller that holds out is credited at most <Math>{"G"}</Math> (Figaro 2026, Definition 7).
                </PaperRun>
                <p>
                    Three state the result the argument uses and the conditions it holds under. (3) Comparisons (a) to (c) of Section 2 hold jointly. After performance resolving is the buyer&rsquo;s strict best reply, and given the buyer&rsquo;s plan and its co-sellers&rsquo; performance, performing is each seller&rsquo;s (Figaro 2026, Theorems 1 and 3). (4) Commit and resolve are the only operations that move a bond (stipulated: the mechanism&rsquo;s definition). The chain executes the two operations as written, and no party holds an admin, pause, or upgrade power over them (stipulated). An exit from the bonded state would change the game the two Nash equilibria were derived for (Figaro 2026, Theorem 2). (5) The parties are beyond each other&rsquo;s coercive reach. Within reach a party has a channel outside the game entirely, and coercion can replace the bond (Figaro 2026, Standing Assumptions).
                </p>
                <p>
                    Three come from the tradition the claim addresses. (6) <em>Macht</em> (power) is the chance of carrying out one&rsquo;s will in a social relationship despite resistance; <em>Herrschaft</em> (domination, or authority when legitimate) is the chance that a command will be obeyed (Weber [1922] 1978). The question of legitimacy arises only where power or authority is exercised (stipulated). (7) A threat proposes to make the recipient worse off than it would be in the normal and expected course of events if it does not comply; an offer proposes to make it better off if it accepts (Nozick 1969). (8) Pre-commitment is a self-binding move made at consent (Elster 1979). The tradition&rsquo;s alternative is the sword: covenants without it &ldquo;are but words&rdquo; (Hobbes 1651, chap. 17), laws are commands backed by sanctions (Austin 1832), and sanctions protect voluntary compliance against those who refuse it (Hart 1961). The sword is swung at breach.
                </p>
                <p>
                    The last two fix the history of the bond and the domain of the claim. (9) In the architectures the legal tradition served, a bond was either held by an intermediary or a court, each with authority over it, or absent altogether (stipulated). Outside that tradition, Williamson&rsquo;s (1983) hostage put the bond in a fourth hand: the counterparty&rsquo;s. The two-sided deposit made defection cost each party more than cooperation (Nakamoto, aceat64, and ribuck 2010). Its smart-contract form put both deposits in no hand with authority, and only the buyer could release them, by confirming receipt (Solidity Team 2015). (10) The obligation is (a) priceable in the process&rsquo;s denomination, (b) bilateral or composable into bilateral orders under one buyer, and (c) voluntary at the moment of bonding. It is also (d) specifiable in clauses accepted at consent, and (e) made between parties who are remote in the sense of premise 5 (stipulated).
                </p>
                <PaperRun title="How the argument runs.">
                    The argument takes nine steps, in the order in which the paper takes them. The first four concern the tradition&rsquo;s sword and the hand that held the bond. Step 1 unbundles the sword. By premises 6 and 8 the tradition&rsquo;s sword joins two things, power and authority, and the sword Austin and Hart analyze presupposes the authority (Section 3). Step 2 shows that every holder held authority. By premise 9, every hand that held the bond in the architectures the legal tradition served held authority over it, and the smart-contract form of the two-sided deposit is where coercion varied, in one bilateral exchange (Section 3). Step 3 removes the hand. By premises 1, 4, and 9 no one holds the bond with a decision over it: its payouts are fixed by the signatures at consent, and the one decision left is the buyer&rsquo;s resolution, against its own bond (Section 3). Step 4 finds neither <em>Macht</em> nor <em>Herrschaft</em>. By premises 1, 2, 3, and 6 no will is carried out against a holdout&rsquo;s resistance and no command is obeyed, so the mechanism exercises neither component of coercion (Section 3).
                </PaperRun>
                <p>
                    Two steps then read the bond against the tradition&rsquo;s own distinctions. Step 5 reads the proposal as an offer, not a threat. By premise 7 and comparison (a) of premise 3, the proposal to trade under bonds is an offer, and a buyer&rsquo;s threat never to resolve is not credible after performance (Section 4). Step 6 reads the bond as pre-commitment, not retribution. By premises 1 and 8 the bond binds at consent, from the party&rsquo;s own resources, so it substitutes pre-commitment for retribution (Section 4).
                </p>
                <p>
                    The last three steps set the limits of the claim. Step 7 states the reach condition. By premise 5, a party within reach can coerce from outside the game. What Steps 3 to 6 establish about the mechanism therefore shows that no coercion is exercised in the trade, and shows it only when the parties are remote (Section 5). Step 8 draws the boundary. By premise 10 the substitution reaches priceable, bilateral, voluntary, clause-specifiable obligations between remote parties, and nothing outside them (Section 6). Step 9 concludes that the question is vacated here and narrowed elsewhere. By premise 6 and Steps 4 and 8, where the domain holds no coercion is exercised and its legitimacy is not in question; elsewhere the question keeps its full urgency over a smaller domain (Section 7 and Section 8).
                </p>
                <PaperRun title="Conclusion.">
                    By Steps 1 to 9, coercion is a variable, not a constant. In priceable, bilateral, voluntary commerce between parties beyond each other&rsquo;s coercive reach, bonds locked at consent exercise neither coercion&rsquo;s forcing component nor its authority component, and performance is each party&rsquo;s best reply to the others&rsquo; plans. The question of legitimate coercion is vacated there and keeps its full urgency over a smaller domain.
                </PaperRun>
                <PaperRun title="Falsifier.">
                    The claim is false if either of two things is shown. The first is an operation or payoff of the bonded game through which a party&rsquo;s performance or resolution is obtained against its best reply, where the parties are beyond each other&rsquo;s coercive reach. A transfer that reaches a holdout&rsquo;s bond or retention would be one such operation; a command the holdout must obey would be another such channel. The second is a priceable, bilateral, voluntary, clause-specifiable trade between remote parties in which universal performance, with resolution once performance has occurred, is not a Nash equilibrium of the bonded game.
                </PaperRun>
                <PaperRun title="Scope.">
                    The claim covers priceable, bilateral, voluntary, clause-specifiable obligations between parties beyond each other&rsquo;s coercive reach, in normal application, as two Nash equilibria proved under the bonding game&rsquo;s assumptions, one between the buyer and each seller and one among the sellers, and not as an observation. Performance is each seller&rsquo;s best reply given the buyer&rsquo;s plan and its co-sellers&rsquo; performance, and the profile in which a buyer resolves regardless is a failed outcome of the same game, which the claim does not cover. Whether a performance met the agreement remains a question for the parties and for outside forums, whose rulings reach a party through that party&rsquo;s own law. Criminal harm, externality, public goods, status, rights, defense, fraud, systemic risk, and the exception stay with the sovereign; a trade within reach falls outside the claim.
                </PaperRun>
                <PaperRun title="The reading of coercion.">
                    We read coercion in Nozick&rsquo;s sense throughout, using the baseline test that separates threats from offers (Nozick 1969); Section 7 also tests the mechanism against Pettit&rsquo;s (1997) republican sense.
                </PaperRun>
            </PaperSection>

            <PaperSection title="2. The Mechanism">
                <p>
                    A <em>process</em> is one buyer&rsquo;s trade with one or more sellers, run through a mechanism of two operations, commit and the buyer&rsquo;s resolution, which smart contracts execute. A smart contract is a program that runs exactly as it was deployed on a public chain. A public chain is a shared ledger that any party can read and write to, maintained by a network that no single party runs. Each <em>order</em> in a process is one commitment between the buyer and one seller, signed by both. The commitment carries the payment, the seller&rsquo;s cumulative value, the denomination, and a fingerprint of the agreement. The <em>denomination</em> is the single token in which every payment and bond in the process is counted; the parties name it in the commitment they sign. A token is a transferable unit whose balances a contract on the chain keeps.
                </p>
                <p>
                    Each party acts through a <em>wallet</em> (an account controlled by a private key, which the party uses to sign and to hold tokens). The <em>agreement</em> is the <em>clauses</em> (each one reusable term published for anyone to compose) composed for one buyer&ndash;seller relationship, filled with the particulars of this trade and signed as the order&rsquo;s terms. The chain holds the agreement&rsquo;s fingerprint, never its text, and it never tests whether performance occurred.
                </p>
                <p>
                    The mechanism is two compositions. <em>Asymmetric bonding</em> operates at commit: the buyer locks <Math>{"2P"}</Math>, which includes the payment, and each seller locks <Math>{"2G"}</Math>, where <Math>{"G"}</Math> is the cumulative value through its order, including its own payment. The schedule is fixed by the parties&rsquo; signatures, never by a report taken afterwards. <em>Buyer dominance with atomic resolution</em> acts at the end: only the buyer can resolve, and one act resolves every order of the process or none. Resolution pays every seller its payment and refunds every bond to the party that posted it: each seller&rsquo;s bond in full, and the buyer&rsquo;s bond minus the payments it carried. Until the buyer resolves, every bond stays locked, including those of sellers that have performed, and no clock runs. A buyer that never resolves leaves them locked. A buyer that loses its key, having made no provision while it held it, strands every bond in its process; that is the deterrent&rsquo;s price.
                </p>
                <p>
                    The payoffs count two things: what the mechanism moves, and what a party retains off the chain, credited at the value the parties signed. For a single order, where <Math>{"G = P"}</Math>, the buyer&rsquo;s and the seller&rsquo;s payoffs are as follows (buyer first, seller second; rows give the seller&rsquo;s action, columns the buyer&rsquo;s):
                </p>
                <Math display>{"\\begin{array}{l|cc} & \\text{resolution} & \\text{no resolution} \\\\ \\hline \\text{performance} & (0,\\ +P) & (-P,\\ -2G) \\\\ \\text{no performance} & (-P,\\ \\le P+G) & (-2P,\\ \\le -G) \\end{array}"}</Math>
                <p>
                    For the buyer and seller of Section 1, the bonds are <Math>{"2P"}</Math> each, and each party is out of pocket by <Math>{"P"}</Math> or more while its defection holds the bonds locked. The doubling is what the retention term requires. A seller that holds out keeps at most <Math>{"G"}</Math>, and a bond equal to that value would be exactly canceled by the taking (Figaro 2026, Definition 7); at <Math>{"2G"}</Math>, the holdout is out of pocket by <Math>{"G"}</Math>. A buyer that never resolves keeps the goods, worth <Math>{"P"}</Math>, against a locked <Math>{"2P"}</Math>, and so is out of pocket by <Math>{"P"}</Math>. Each bond is its own party&rsquo;s deterrent against its own defection.
                </p>
                <PaperRun title="The two Nash equilibria.">
                    Cooperation is a Nash equilibrium between the buyer and each seller, which three comparisons within the same payoff structure verify. (a) After performance, the buyer strictly prefers resolving, at <Math>{"0"}</Math>, to never resolving, at <Math>{"-P"}</Math>; this needs no assumption about the seller. (b) Given (a) and the buyer&rsquo;s plan, to resolve once performance has occurred and not before, the seller strictly prefers performing, at <Math>{"+P"}</Math>, to never performing, at most <Math>{"-G"}</Math>. (c) Given (b), before performance the buyer keeps the process open rather than resolving at once, which would leave it at <Math>{"-P"}</Math>. Comparisons (b) and (c) are the two parties&rsquo; best-response checks against one profile, and they hold jointly: a fixed point, not a chain of steps. Figaro (2026, Theorems 1 and 3) proves it for any number of orders resolved together, in one atomic act.
                </PaperRun>
                <p>
                    With several sellers, each bonds twice the value accumulated through its own order, the most a holdout there could keep, and the deterrent scales with that value. Atomic resolution then makes one seller&rsquo;s holdout keep every co-seller&rsquo;s bond locked, which gives co-sellers reason to press it, and a buyer that withholds resolution after performance gives every seller the same reason to press the buyer. This is the second Nash equilibrium, among the sellers: each performs because the others do (Figaro 2026, Theorems 3 and 4, Corollary 3). The pressure is the parties&rsquo; own, and no one outside the process applies it.
                </p>
                <PaperRun title="Disputes, remedies, and forums.">
                    The mechanism admits two operations that move a bond, commit and resolve, and no exit from the bonded state. An exit would either hand a decision over a bond to a party that posted none, or add an alternative at a node where the comparisons weigh exactly two. Either would change the game for which the two Nash equilibria were derived. Neither carries over to the changed game by inheritance (Figaro 2026, Theorem 2). A disagreement about whether performance met the agreement is decided between the parties while the process stands open, and any remedy is made before the buyer resolves. Resolution is terminal acceptance; a payment is never reversed. An outside forum may rule on the process&rsquo;s data, but it cannot call resolve or reach a bond: it rules, and the buyer resolves.
                </PaperRun>
            </PaperSection>

            <PaperSection title="3. Coercion as a Substrate Variable">
                <p>
                    We use the term <em>substrate</em> for the architecture through which a commitment is made good. A <em>substrate variable</em> is a feature of it that a tradition has held constant because the architectures it served did not let it vary. Coercion is our case. The claim is that both of coercion&rsquo;s components, as Weber distinguishes them (see below), can be set to zero in bilateral commerce between parties beyond each other&rsquo;s coercive reach.
                </p>
                <PaperRun title="Coercion in the dominant tradition.">
                    Austin (1832) defined laws as commands of a sovereign backed by sanctions; an obligation without a sanction is, for him, a moral injunction rather than a legal one. Hart (1961) separated primary rules of obligation from secondary rules of recognition, change, and adjudication, and denied that all law works by sanction. He nonetheless kept a place for sanctions, as the protection owed to voluntary compliance against those who refuse it. Hobbes (1651, chap. 17) had earlier supplied the underlying justification: &ldquo;covenants, without the sword, are but words, and of no strength to secure a man at all.&rdquo;
                </PaperRun>
                <PaperRun title="Power and authority.">
                    Weber ([1922] 1978) separates two things the tradition&rsquo;s sword joins. <em>Macht</em> (power) is the chance of carrying out one&rsquo;s will in a social relationship despite resistance. <em>Herrschaft</em> (domination, or authority when legitimate) is the chance that a command will be obeyed, which requires a relationship of command and obedience. Weber ([1919] 1946) names three pure grounds on which such rule is held legitimate: tradition, charisma, and legality. The sword that Austin and Hart analyze takes the form of <em>Herrschaft</em>, because it presupposes not only force but also the sovereign&rsquo;s recognized authority to use it.
                </PaperRun>
                <p>
                    Commercial law inherits that form. Specific performance and damages rely on the state&rsquo;s capacity to compel a transfer, and the standing threat of those remedies keeps contracts effective when the remedies are not invoked. Williamson&rsquo;s (1985) transaction-cost analysis treats the cost of using courts as one cost the firm may economize on, and it assumes courts remain the residual enforcer. That residual is unevenly available. Cross-border trade meets choice-of-law and choice-of-forum costs that often exceed the trade&rsquo;s value, and parties whose courts do not recognize each other&rsquo;s judgments have no effective remedy. Parties who lack legal personality in any forum where the counterparty could sue, or whose identity is hard to establish, fare no better. Intermediaries (merchant houses, factors, and banks) and extralegal devices such as reputation have served these cases, in the shadow of the state as residual enforcer.
                </p>
                <PaperRun title="Why coercion was a constant.">
                    Under the architectures the legal tradition served, a bond posted to secure a promise was held by one of three hands. When an intermediary held the bond and decided whom to pay, the intermediary&rsquo;s discretion was the coercive mechanism, relocated. When a court held it, the court&rsquo;s standing capacity was the coercive mechanism, made explicit. When there was no bond, the obligation went unenforced and the parties bore the risk. For those architectures the tradition was right: some coercive backstop was structurally necessary, because every hand that held the bond held authority over it.
                </PaperRun>
                <PaperRun title="Where it varied.">
                    Two lines outside the tradition placed the bond elsewhere. Williamson&rsquo;s (1983) hostage puts the bond in a fourth hand, the counterparty&rsquo;s, and the counterparty is tempted to expropriate it. Under the two-sided deposit, both parties deposit more than the trade is worth, so that defection costs each of them more than cooperation does. In the forum thread that set it out, the deposits still sat with an intermediary or with an agreed arbitrator (Nakamoto, aceat64, and ribuck 2010). Its smart-contract form puts them in no hand with authority: the contract holds both, and the buyer alone releases them by confirming receipt (Solidity Team 2015). That form let coercion vary, in one bilateral exchange.
                </PaperRun>
                <p>
                    The bonded mechanism keeps that form&rsquo;s answer and extends it to every order in a process under one buyer. The mechanism holds the bond, whose payouts were fixed by the signatures at consent; the only decision left after consent is the buyer&rsquo;s choice of whether and when to resolve. No party is forced. A seller that holds out keeps what it retains; its bond stays locked and reaches no one, so the holdout is priced, never overpowered.
                </p>
                <p>
                    Neither component is exercised. Not <em>Macht</em>: no will is carried out against the seller&rsquo;s resistance, and the mechanism moves nothing when the seller resists. Not <em>Herrschaft</em>: no one issues the seller a command; what the seller performs is the term it signed at consent, and the buyer&rsquo;s plan adds nothing to that term. Weber counts obedience from interest as obedience, so the case rests on the absence of a command, not on the motive. On Nozick&rsquo;s baseline test the bond is an offer, not a threat (Section 4).
                </p>
                <PaperRemark title="Is the buyer the new sovereign?">
                    Does the buyer&rsquo;s decision simply relocate <em>Herrschaft</em> to the buyer? It does not, for three reasons. First, the buyer&rsquo;s decision is binary (resolve or not) and cannot change any amount or redirect any payment; the signatures fixed these at consent. Second, the buyer&rsquo;s own <Math>{"2P"}</Math> stays locked under every refusal, so withholding after performance leaves the buyer out of pocket by <Math>{"P"}</Math>, by comparison (a). Third, the buyer holds the decision as a party to the trade, under terms the seller signed, not as an authority recognized over the seller beyond the trade. The intermediary of the prior architectures decided over a bond it had not posted; the buyer decides with its own bond beside the seller&rsquo;s.
                </PaperRemark>
            </PaperSection>

            <PaperSection title="4. Pre-commitment Instead of Retribution">
                <p>
                    The bond is <em>pre-commitment</em> in Elster&rsquo;s (1979) sense, a self-binding move made here at the moment of consent. It takes the place of enforcement during performance by making performance each party&rsquo;s best reply. Each party locks its own bond, from its own resources, by its own signature, and both can verify the amounts before signing. Pre-commitment differs from retribution in three structural ways. First, it binds at consent rather than at breach: the binding occurs when the parties agree, not when one of them tries to deviate. Second, the binding resource is the party&rsquo;s own, posted voluntarily, rather than the sovereign&rsquo;s capacity to apply force. Third, the only decision left after consent is held by a party to the trade, the buyer, against its own bond.
                </p>
                <PaperRun title="Hobbes&rsquo;s covenant without the sword.">
                    Hobbes&rsquo;s remark, quoted in Section 3, identifies the problem the tradition has answered since 1651 by building and legitimating sovereign apparatuses. The bonded mechanism answers it otherwise. Here the covenant arrives without the sword: each party&rsquo;s own bond makes performance the better reply, by a bond the party posted itself, locked until the buyer resolves, rather than by force. The challenge is met in bilateral commerce between remote parties and only there; we do not claim it is met elsewhere.
                </PaperRun>
                <PaperRun title="Is this coercion under a friendlier name?">
                    The objection runs: a holdout&rsquo;s bond stays locked against its preference, and that is coercive in the ordinary sense. Nozick (1969) answers it with a baseline, the normal and expected course of events. A threat proposes to make the recipient&rsquo;s position worse than that baseline if it does not comply; an offer proposes to make it better if it accepts. The proposal to trade under bonds is an offer: a party that refuses it stays where it stood, and a party that accepts gains a trade it could not otherwise make. A buyer&rsquo;s threat never to resolve unless the seller concedes is not credible once the seller has performed: by comparison (a), carrying it out leaves the buyer out of pocket by <Math>{"P"}</Math>. What is left is a locked bond the party itself signed, not a condition another agent can credibly attach to its compliance. That is the ordinary structure of voluntary commerce, and it differs in kind from a sovereign&rsquo;s capacity to apply force to a party who never consented.
                </PaperRun>
                <PaperRemark title="On the limit of the claim.">
                    The distinction between pre-commitment and retribution is structural, not ethical. We do not claim pre-commitment is morally superior; that is a normative question on which the mechanism takes no position. The two differ in agent, timing, and relation to consent, and so they call for different political-philosophical analyses.
                </PaperRemark>
            </PaperSection>

            <PaperSection title="5. Distance Decides Whether the Bond Can Do the Work">
                <p>
                    Whether the bond can do the work depends on the <em>social distance</em> between the parties, along three dimensions. Geographic distance removes in-person renegotiation, local intermediaries, and, at the limit, direct physical compulsion. Jurisdictional distance removes a shared sovereign&rsquo;s courts, damages, and fraud sanctions, or makes them cost more than the trade is worth; parties under sovereigns that do not recognize each other&rsquo;s judgments, or under none, lack the apparatus entirely. Identity distance removes reputation: strangers with no shared community and no prior dealing have no future standing to lose.
                </p>
                <p>
                    Within reach, coercion can replace the bond, and the payoffs do not price this channel. A party who can reach the buyer can force it to call resolve, or keep it from calling. A party who can reach a seller can force its performance or its holdout, and by atomic resolution a forced holdout keeps every co-seller&rsquo;s bond locked. Each party&rsquo;s own state can reach it in this way, and this is how a forum&rsquo;s ruling reaches a party through the party&rsquo;s own law: the ruling acts on a party, never on a bond.
                </p>
                <p>
                    When distance is high on all three dimensions, no such channel exists and the bond does the work alone; the bond then makes the difference between a trade and no trade. The decisive cases are those prior architectures could not serve. They are cross-border commerce with no shared sovereign, exchange between parties whose identities cannot be established, trade between software agents, and commerce by people who lack legal personality anywhere the counterparty can sue. This is a structural observation about where the mechanism does decisive work, not a prediction of where it will be adopted.
                </p>
                <PaperRemark title="Is the claim circular?">
                    The worry is that remote parties cannot coerce each other anyway. The claim is not circular. Remoteness removes coercion&rsquo;s availability, and on the tradition&rsquo;s account it thereby removes the promise: between such parties a covenant is but words (Section 1). The claim is that the promise holds there all the same, as each party&rsquo;s best reply, so coercion is not the condition of a good promise. Within reach a party holds a channel outside the game, coercion, which the payoffs do not price, so neither the Nash equilibria nor the absence of coercion is claimed there.
                </PaperRemark>
                <PaperRemark title="Is the bond stronger at distance?">
                    A common intuition holds that the bond&rsquo;s incentives are stronger at distance and weaker in proximity. The incentives do not change with distance: the schedule is twice the payment and twice the cumulative value everywhere. What distance changes is whether a channel outside the game exists.
                </PaperRemark>
                <PaperRemark title="Who can post the bond?">
                    Does the requirement to lock twice the payment, and twice the cumulative value, put the mechanism beyond the means of the parties it serves at a distance? The bond asks for tokens, never for standing: no legal personality, identity, or history is needed to post it. Each bond is refunded at resolution, the buyer&rsquo;s less the payment it carried. Its price is therefore the time value of the bonded tokens over the process&rsquo;s duration, plus the network&rsquo;s gas (its charge for executing a call) for each order&rsquo;s commit and for the single resolution. A party that does not yet hold the tokens cannot yet bond, and the schedule is the same for every party.
                </PaperRemark>
            </PaperSection>

            <PaperSection title="6. The Boundary: What Shrinks, What Stays">
                <PaperRun title="Inside the boundary.">
                    The bonded mechanism substitutes for coercion in obligations that meet the five conditions of premise 10 (Section 1). Conditions (a) to (d) cover the ordinary forms of commerce: sale of goods, services, delivery, payment, and representations against measurable standards. For these obligations the mechanism makes performing each party&rsquo;s best reply to the other&rsquo;s plan, by the comparisons of Section 2, without an external coercive backstop.
                </PaperRun>
                <p>
                    The work of the regulatory apparatus adjacent to enforcement likely narrows to what bonding leaves untouched. Antitrust regimes constrain intermediaries with market power; where no intermediary holds the bond, those regimes have less to act on. Cross-border dispute regimes choose between sovereign apparatuses; where the bond makes the obligation good before the trade, that choice governs only the questions Section 8 leaves to outside forums.
                </p>
                <p>
                    Consumer-protection regimes address an information asymmetry between seller and buyer, and the seller&rsquo;s attestations narrow it. An <em>attestation</em> is a statement a party signs, while the process is open, about a clause of its agreement; the chain never checks whether it is true. What makes one worth relying on is its cost to the seller: the buyer may withhold resolution, with its own bond locked beside the seller&rsquo;s, until a false claim is put right. After resolution the claim stays in the public data. This discipline applies to each signer individually, not to parties acting together. Each regime also addresses concerns the change leaves untouched: systemic risk, fraud, market manipulation.
                </p>
                <PaperRun title="Outside the boundary.">
                    The mechanism cannot substitute for coercion where the obligation is non-priceable, non-bilateral, or non-voluntary. Violence against a person cannot be made commensurable with a sum in a way that captures the violation. Third parties harmed by an externality are not parties to the bond. And a party that harms without consent has posted no bond at the moment of harm. These cases include criminal harm, large environmental externality, public goods under free riding, status questions such as citizenship and legal personality, fundamental rights adjudication, and defense of the territory. Here the conditions for the mechanism are absent, and substituting a bond for the sovereign would require the substitution itself to be sovereign-backed, which would not be a substitution at all.
                </PaperRun>
                <p>
                    The boundary is structural, set by the conditions under which bonded pre-commitment operates, not by a moral or political choice. It moves as clauses are written for obligations not yet priceable in practice. Its structural limits do not move: non-consent at the moment of harm, externality on non-parties, and the non-priceability of certain violations are categorical. The state&rsquo;s coercive apparatus is bounded rather than made unnecessary.
                </p>
                <PaperRemark title="Where do straddling regimes fall?">
                    Some regimes straddle the boundary. Securities regulation is one: the part that targets intermediaries shrinks, the part that prices systemic risk to non-parties stays, and the part that defines status categories, such as qualified investors, also stays. Sorting a given regime&rsquo;s functions is an empirical exercise. The structural claim is narrower: the boundary is real, and a contested case falls on one side or the other on structural grounds, not political ones.
                </PaperRemark>
            </PaperSection>

            <PaperSection title="7. The Democratic-Republican Apparatus: Narrowed, Not Reformed">
                <PaperRun title="Subtraction, not reform.">
                    Constitutional democracies exercise power through four levers: legislation, executive enforcement, adjudication, and the franchise. Each has its characteristic abuse. Regulatory capture is analyzed by Stigler (1971). The executive&rsquo;s limit case is the decision on the exception that Schmitt ([1922] 1985) placed at the core of sovereignty. Adjudication drifts, the franchise is manipulated, and organized groups lobby across all four (Olson 1965).
                </PaperRun>
                <p>
                    The bonded mechanism corrects none of these. Capture continues wherever regulation does, and judicial drift wherever courts adjudicate. What changes is the domain: where bonds make bilateral obligations good before the trade, legislators are likely to have fewer rules to write, courts fewer cases to hear, and the executive less to enforce. The work of constraining the levers continues, over a smaller domain.
                </p>
                <PaperRun title="Freedom as non-domination.">
                    Pettit (1997) reads liberty as the absence of a <em>capacity</em> for arbitrary interference, not merely of interference in fact, and the test is sharper here than Nozick&rsquo;s. No third party holds such a capacity inside the mechanism: not a manager, not a foundation, and not a court, which may rule on the process&rsquo;s data but cannot reach a bond (Section 2). A counterparty&rsquo;s reach over the buyer would be one such capacity outside the mechanism, and remoteness excludes it. The buyer&rsquo;s own state keeps its reach, which acts through the buyer&rsquo;s law (Section 8), never on a bond. The buyer does hold one: it can withhold resolution indefinitely, and a buyer willing to stay out of pocket by <Math>{"P"}</Math> can keep a performing seller at <Math>{"-2G"}</Math> rather than <Math>{"+P"}</Math>. That capacity is not arbitrary in Pettit&rsquo;s sense, for the three reasons of Section 3. The seller signed the terms that grant it, it ranges over one binary decision that changes no amount, and it is used only with the buyer&rsquo;s own bond locked beside the seller&rsquo;s.
                </PaperRun>
                <p>
                    No seller can resolve. A seller does hold one capacity: to hold out, and so keep its co-sellers&rsquo; bonds locked. It holds it on terms each co-seller accepted when it committed into the process, and uses it only with its own bond locked in the same process. By comparison (b), a holdout ends at no better than <Math>{"-G"}</Math>, against <Math>{"+P"}</Math> for performing. This is the same structure as the buyer&rsquo;s. What the architecture removes is every unbonded position from which interference could be exercised. The capacities it leaves are held by bonded parties, each bound by its own bond.
                </p>
                <p>
                    A democratic-republican order&rsquo;s other justifications are independent of its coordinating role in commerce: legitimating coercion, protecting rights against arbitrary authority, collective self-determination (Pettit 1997, 2012), and adjudicating among competing visions of the good. The change leaves them untouched. Only the coordinating function shrinks.
                </p>
            </PaperSection>

            <PaperSection title="8. Who Decides the Exception?">
                <p>
                    Schmitt ([1922] 1985) argues that any rule-system requires an extralegal decision on the exception, and that the sovereign is whoever decides whether a case is a normal application of the rules. If the bonded mechanism were a rule-system, it would, on his account, need a sovereign to decide when it does not apply. Our response is that it is not a rule-system in his sense. It runs where its conditions hold and is silent where they do not. Whether a commitment was procured under duress, whether an outcome violates public policy, whether a party lacked capacity: the mechanism decides none of these. They are decided, where they are decided at all, by outside forums applying their own constitutional and doctrinal apparatus to the process&rsquo;s data as evidence.
                </p>
                <p>
                    The challenge therefore holds, but at a different level from the one Schmitt intended. The mechanism cannot decide its own exceptions, which is why the exception stays with outside forums and why our claim covers bilateral commerce in normal application. A forum&rsquo;s ruling reaches the parties through their own law (Section 5). The mechanism has no authority to extend itself and none to retract itself, and that is what makes its coexistence with conventional sovereignty architectural rather than negotiated.
                </p>
            </PaperSection>

            <PaperSection title="9. Conclusion">
                <p>
                    Coercion has been load-bearing in the tradition&rsquo;s account of commercial enforcement because every architecture the tradition served bundled the forcing of performance with an authority that held the bond. Bonds locked at consent, under a resolution that only the buyer can make and only against its own bond, need neither the forcing nor the authority in priceable, bilateral, voluntary commerce between parties beyond each other&rsquo;s coercive reach. There performance is each party&rsquo;s best reply to the others&rsquo; plans. The question of legitimate coercion is vacated in that domain rather than answered, and it keeps its full urgency over the smaller domain that remains. The mechanism itself takes no political position: the positions live in the terms the parties compose over it and select. The tradition is not refuted; the place where its central question must be answered has moved.
                </p>
            </PaperSection>
        </PaperLayout>
    );
}
