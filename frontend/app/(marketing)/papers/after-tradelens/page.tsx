import type { Metadata } from "next";
import { PAPER_CELL } from "@/components/papers/tableCell";
import { withOg } from "@/lib/shared/pageMetadata";
import {
    PaperLayout,
    PaperSection,
    PaperRun,
    PaperScroll,
} from "@/components/papers/PaperLayout";
import { Math } from "@/components/papers/Math";
import { DesignGraphCollapseFigure } from "@/components/figures/DesignGraphCollapseFigure";

export const metadata: Metadata = withOg({
    title: "After TradeLens: A Permissionless Bonded Replacement — Figaro",
    description:
        "We read TradeLens's failure as structural: a competitor-controlled platform asks rival carriers to ratify a competitor's gatekeeping, and no governance fix removes that request. On that reading the fix is a published composition each party signs into, one order at a time; bonded and permissionless, it coordinates the inter-logistics perimeter.",
});

const HANDOFF_CHAIN = `        shipper (origin country)
            |
            | handoff: goods presented for shipment
            v
        freight forwarder + NVOCC
            |   (forwarder coordinates multimodal
            |    movement; NVOCC issues house
            |    bill of lading)
            v
        origin inland leg (truck or rail to port)
            |
            | handoff: container stuffed and sealed
            v
        inspection service (pre-shipment, optional)
            |
            | acceptance outcome: conforming
            v
        port of loading (terminal services)
            |
            | handoff: container loaded; master bill of lading issued
            v
        ocean carrier
            |
            | courier process events (positions in evidence),
            | seal events,
            | cold-chain periods (if reefer)
            v
        port of discharge (terminal services)
            |
            | handoff: container discharged
            v
        customs agent + customs authority
            |   (agent files the entry for the
            |    importer; authority is a seller
            |    for clearance service and duty)
            v
        destination inland leg
            |
            | handoff: container delivered to consignee
            v
        consignee (importer, the root buyer)`;

function CodeBlock({ children }: { children: string }) {
    return (
        <pre className="paper-code my-4 overflow-x-auto rounded border border-default p-4 text-xs leading-relaxed font-mono text-ink-body whitespace-pre">
            {children}
        </pre>
    );
}

export default function AfterTradeLensPaper() {
    return (
        <PaperLayout slug="after-tradelens"
            title="After TradeLens"
            subtitle="A Permissionless Bonded Replacement"
            author="Figaro"
            date="May 2026"
            watermark="Figaro Protocol · Preprint"
            abstract={
                <>
                    <p>
                        TradeLens, the IBM&ndash;Maersk container-shipping platform, was switched off in 2023 although, by Maersk&rsquo;s count, carriers covering more than half the world&rsquo;s ocean container cargo had joined it. We read the failure as one of governance shape rather than software. A platform controlled by one carrier asks its rivals to ratify that carrier&rsquo;s gatekeeping, and the rivals joined while hedging across a competing consortium. On this reading no formal-governance fix removes that requirement, because the requirement comes from the shape and not from any promise the controller makes.
                    </p>
                    <p>
                        We then develop a permissionless, decentralized alternative at the same perimeter, built on Figaro&rsquo;s two mechanisms: asymmetric bonding, and buyer dominance with atomic resolution. Every carrier, port, forwarder, inspector, insurer, credit issuer, and customs authority is a wallet, and each is a seller to one buyer, the importer. At each commit both parties bond. For parties beyond each other&rsquo;s coercive reach, the bonds make resolving after performance the importer&rsquo;s best move. Against that plan, while the other sellers perform, they make performing each seller&rsquo;s best move. The importer bonds twice the order&rsquo;s payment, and the seller twice the value the process has accumulated through its order. That value grows with the order&rsquo;s depth in the process, and it is the most a holdout there could keep. The importer alone resolves, and resolution pays every seller and refunds every bond at once. We work the bonds through a thirteen-order shipment, derive the bonded interest each seller holds in every other seller&rsquo;s performance, map the published clauses onto the agreements, and treat a cargo sale in transit as an outside event squared before resolution. The contribution is the composition and its operational properties, in the register of industrial engineering; the mechanism-design results it rests on are restated, not extended.
                    </p>
                </>
            }
            references={
                <>
                    <li>CargoX. n.d. &ldquo;CargoX Platform Compliance.&rdquo; Accessed October 18, 2026. https://cargox.io/legal-compliance-and-standards/.</li>
                    <li>Figaro. 2026. &ldquo;Asymmetric Bonding and Buyer Dominance: Two Composing Mechanisms for N-Party Coordination Among Strangers.&rdquo; Preprint. Accessed October 18, 2026. https://figaroprotocol.com/papers/asymmetric-bonding/.</li>
                    <li>ICC (International Chamber of Commerce). 2019. <em>Incoterms 2020: ICC Rules for the Use of Domestic and International Trade Terms</em>. ICC Publication 723E. Paris: ICC.</li>
                    <li>IMDA (Infocomm Media Development Authority of Singapore). 2026. &ldquo;What Is TradeTrust.&rdquo; TradeTrust. Last modified April 10, 2026. Accessed October 18, 2026. https://www.tradetrust.io/about/what-is-tradetrust.</li>
                    <li>Jensen, Thomas, Jonas Hedman, and Stefan Henningsson. 2019. &ldquo;How TradeLens Delivers Business Value with Blockchain Technology.&rdquo; <em>MIS Quarterly Executive</em> 18 (4): 221&ndash;243. https://doi.org/10.17705/2msqe.00018.</li>
                    <li>Ledger Insights. 2020. &ldquo;COSCO, CMA CGM to Become Shareholders in GSBN Blockchain Shipping Consortium.&rdquo; <em>Ledger Insights</em>, February 28, 2020. Accessed October 20, 2026. https://www.ledgerinsights.com/blockchain-shipping-consortium-cosco-cma-cgm-hapag-lloyd-gsbn/.</li>
                    <li>The Loadstar. 2022. &ldquo;AP M&oslash;ller-M&aelig;rsk and IBM to Discontinue TradeLens.&rdquo; <em>The Loadstar</em>, November 29, 2022. Accessed October 20, 2026. https://theloadstar.com/ap-moller-maersk-and-ibm-to-discontinue-tradelens/.</li>
                    <li>Maersk (A.P. Moller &ndash; Maersk). 2019. &ldquo;TradeLens Blockchain-Enabled Digital Shipping Platform Continues Expansion with Addition of Major Ocean Carriers Hapag-Lloyd and Ocean Network Express.&rdquo; Press release, July 2, 2019. Accessed October 20, 2026. https://www.maersk.com/news/articles/2019/07/02/hapag-lloyd-and-ocean-network-express-join-tradelens.</li>
                    <li>Maersk (A.P. Moller &ndash; Maersk). 2022. &ldquo;A.P. Moller &ndash; Maersk and IBM to Discontinue TradeLens, a Blockchain-Enabled Global Trade Platform.&rdquo; Press release, Copenhagen, November 29, 2022. Accessed October 20, 2026. https://www.maersk.com/news/articles/2022/11/29/maersk-and-ibm-to-discontinue-tradelens.</li>
                    <li>Ramberg, Jan. 2011. <em>ICC Guide to Incoterms 2010: Understanding and Practical Use</em>. ICC Publication 720E. Paris: ICC.</li>
                    <li>Sarker, Suprateek, Stefan Henningsson, Thomas Jensen, and Jonas Hedman. 2021. &ldquo;The Use of Blockchain as a Resource for Combating Corruption in Global Shipping: An Interpretive Case Study.&rdquo; <em>Journal of Management Information Systems</em> 38 (2): 338&ndash;373. https://doi.org/10.1080/07421222.2021.1912919.</li>
                    <li>UNCITRAL (United Nations Commission on International Trade Law). 2017. <em>UNCITRAL Model Law on Electronic Transferable Records</em>. Adopted July 13, 2017. Accessed October 20, 2026. https://uncitral.un.org/en/texts/ecommerce/modellaw/electronic_transferable_records.</li>
                </>
            }
        >
            <PaperSection title="1. Introduction">
                <p>
                    A single vessel of 20,000 TEU (twenty-foot equivalent units) carries cargo for thousands of shippers through several ports and jurisdictions to many consignees. Each box is documented by bills of lading, customs filings, emissions statements, and handoff papers that no single party originates. The information problem is familiar to everyone in the trade: duplicated paper, opaque vessel positions, contested seal integrity, and at border points the corruption that paper documentation leaves room for (Sarker et al. 2021).
                </p>
                <p>
                    TradeLens, developed by IBM and Maersk, was a prominent attempt at a digital answer. It was a permissioned blockchain on which participants would publish operational events that every party to a shipment could read (Jensen et al. 2019). It worked technically and was switched off in 2023. Section 2 argues that the binding constraint was the platform&rsquo;s governance shape: rival carriers joined, but would not consolidate under a platform a competitor controlled.
                </p>
                <p>
                    In shipping, a counterparty&rsquo;s promise is made good after the fact: by the contract of carriage and the courts and arbitrators behind it, by the issuing bank, by an insurer&rsquo;s claim. Each of those routes acts once a loss has occurred and a party has asked for it. The composition developed here makes each order&rsquo;s promise good before the trade, by the bonds both parties lock at commit.
                </p>
                <PaperRun title="The alternative this paper develops.">
                    If the shape is the problem, the fix is a published composition each party signs into, one order at a time. We develop a composition at the same perimeter TradeLens attempted: <em>inter-logistics coordination</em> among ocean carriers, ports of loading and discharge, customs authorities, freight forwarders, NVOCCs (non-vessel-operating common carriers, which issue their own bills of lading), customs agents, letter-of-credit (LC) issuers, marine insurers, and inspection services. It is built on Figaro, a permissionless and decentralized protocol for bonded commitments.
                </PaperRun>
                <PaperRun title="Wallets and the assets behind them.">
                    Every party is a wallet, and behind each wallet stands an off-chain productive asset: a vessel, a terminal&rsquo;s berth and cranes, a customs authority&rsquo;s clearance service, a forwarder&rsquo;s routing capability, an inspector&rsquo;s presence on the ground. A person or an autonomous agent operates the wallet for the asset, and the protocol treats the two alike. Public authorities take part on the same terms as commercial providers. Buyer and seller are positions a wallet holds in one process, not kinds of party.
                </PaperRun>
            </PaperSection>

            <PaperSection title="2. TradeLens Failed on Its Governance Shape, Not Its Software">
                <PaperRun title="What TradeLens was.">
                    TradeLens was a permissioned blockchain platform for global container shipping, jointly developed by IBM and Maersk and operated from 2018 to early 2023. Its stated goal was one tamper-evident account of every container&rsquo;s journey, readable by all parties to the shipment: bills of lading, customs filings, port handoffs, and vessel positions. Its design assumed that the major ocean carriers would join, so that shippers could rely on one ledger across carriers. Jensen et al. (2019) give the business-value case as it stood before the shutdown; the governance reading below is ours.
                </PaperRun>
                <PaperRun title="The adoption shape.">
                    Carriers did join. By July 2019 CMA CGM and MSC had announced that they would, and that month Hapag-Lloyd and Ocean Network Express announced that they would too; with those additions, Maersk put the platform&rsquo;s scope at more than half the world&rsquo;s ocean container cargo (Maersk 2019). The same carriers kept a second option open. The Global Shipping Business Network (GSBN), a rival blockchain consortium unveiled in 2018, signed a shareholders&rsquo; agreement in February 2020 with nine carriers and terminal operators, CMA CGM and Hapag-Lloyd among them (Ledger Insights 2020). Two TradeLens carriers had thus signed to become shareholders of its competitor. In November 2022 Maersk and IBM announced the shutdown, stating that &ldquo;the need for full global industry collaboration has not been achieved&rdquo; and that the platform would go offline by the end of the first quarter of 2023 (Maersk 2022; The Loadstar 2022).
                </PaperRun>
                <PaperRun title="Why joining was not consolidating.">
                    The split formed because the non-Maersk carriers identified a strategic problem in the platform&rsquo;s shape and hedged against it. A platform controlled by Maersk, with IBM as its technology provider, is a coordination layer whose accountability runs to one industry participant. Its rivals are asked to provision operational data into a layer whose contested cases that participant&rsquo;s interests will shape. A rival reading explains the failure by adoption dynamics: shippers want one ledger covering nearly all their cargo, and with the industry split across two consortia no platform covered it. Without that coverage shippers would not commit, and without shippers carriers had no reason to consolidate. That reading is correct but incomplete, because it does not say why the split formed.
                </PaperRun>
                <p>
                    The argument is not that Maersk acted in bad faith or that the formal governance was inadequate. It is that a competitor-controlled infrastructure requires competitors to ratify the controller&rsquo;s position, and no formal arrangement removes that requirement: the controller cannot promise the shape away, because the shape is not a promise. The refusal is hard to read from a membership list, since competitors join; what they withhold is exclusivity. The lesson generalizes to any platform whose accountability runs to a participant of its own industry.
                </p>
                <p>
                    Does this condemn every collective arrangement? It does not. A utility its members own jointly, none of whom controls it, is a different object from a platform controlled by one participant in the industry it serves, and the carriers refused only the second. This paper compares the bonded composition with the controlled platform only; what a jointly owned utility gives and withholds is another treatment&rsquo;s subject.
                </p>
                <PaperRun title="The claim, its premises, and what would refute it.">
                        The claim is that a platform controlled by one participant of its industry asks its rivals to ratify that participant&rsquo;s control of the coordination layer, and that a published bonded composition, signed into one order at a time, coordinates the same perimeter without making that request. Six premises carry it. (1) Hapag-Lloyd and Ocean Network Express joined TradeLens in 2019 (Maersk 2019), and in 2020 two of its carriers signed to become shareholders of its competitor (Ledger Insights 2020). (2) Its operators closed it for want of full industry collaboration (Maersk 2022). (3) A coordination layer accountable to one industry participant has its contested cases shaped by that participant&rsquo;s interest, so rivals who provision it ratify that control, and what they withhold when they hedge is exclusivity (stipulated: the governance reading above). (4) Under the bonded mechanism, for parties beyond each other&rsquo;s coercive reach (neither can reach the other to take by force what it is owed), cooperation is a Nash equilibrium between the buyer and each seller at every order of a process, and another among the sellers, each of which performs because the others do (Figaro 2026, Theorems 1 and 3, Corollary 3), and the comparisons contain the process&rsquo;s own bonds and payments and no outside party (stipulated: a reading of those theorems). (5) The composition of Section 4 covers the TradeLens perimeter, every party that adds value a seller to the importer (Section 4). (6) A seller that signs an order under it accepts only its counterparty&rsquo;s resolution of their own process, which is buyer dominance over one trade. It accepts no party&rsquo;s control of the layer the composition runs on, which is fixed code every wallet calls on the same terms (Sections 3 and 8). Step 1, from premises 1 to 3: the rivals&rsquo; hedge was the withholding of exclusivity, which is the refusal of the ratification the shape asked for, and by premise 3 the same holds of any platform so controlled. Step 2, from premises 4 to 6: the composition coordinates the same perimeter, and signing an order under it ratifies no control of the layer, so it makes no such request. Conclusion: a platform controlled by one participant of its industry asks its rivals to ratify that participant&rsquo;s control of the coordination layer, and the published bonded composition coordinates the same perimeter without making that request. The claim is refuted by rival carriers consolidating under a competitor-controlled platform without hedging, or by a party that must ratify a third party&rsquo;s control of the layer to sign an order under the composition. Its scope is the reach condition of premise 4 and the four conditions of Section 9.
                    </PaperRun>
            </PaperSection>

            <PaperSection title="3. The Mechanism">
                <p>
                    Figaro&rsquo;s Core is a small set of smart contracts with two calls, commit and resolve; we call the rules those calls enforce <em>the mechanism</em>. This section fixes the vocabulary and restates the slice the argument uses of its two Nash equilibria, one for each call; both, with their proofs for any number of orders resolved together, are given in Figaro (2026).
                </p>
                <PaperRun title="The terms.">
                    A <em>process</em> is one buyer&rsquo;s trade with any number of sellers, opened by its first commit, the root, and closed by the buyer&rsquo;s resolution; that buyer is the root buyer. An <em>order</em> is one buyer&ndash;seller commitment inside a process. A <em>clause</em> is one reusable term, registered publicly under the hash of its specification. An <em>agreement</em> is the clauses composed for one buyer&ndash;seller relationship. It is registered value-free under its agreement hash. The agreement hash is the merkle root (a single hash committing to every clause of the agreement) over one leaf per clause with the designer&rsquo;s fills. At checkout the parties fill and sign it, and its merkle root is what the order&rsquo;s commitment carries. A <em>process design</em> is a list of registered agreements composed into one reusable design, registered once and run as many processes. <em>Composition</em> is how all of it is built: a designer composes, a seller binds a process design by naming it in its published profile, and a buyer selects among the process designs its sellers bind.
                </PaperRun>
                <PaperRun title="Commit: asymmetric bonding.">
                    An order is signed by both its parties and bonded on both sides, so each can count on the other before the trade. For an order with payment <Math>{"P > 0"}</Math>, the buyer locks <Math>{"2P"}</Math> and the seller locks <Math>{"2G"}</Math>, where <Math>{"G"}</Math> is the cumulative value through that seller&rsquo;s order, <em>its own payment included</em>: <Math>{"G_i = \\sum_{j \\leq i} P_j"}</Math>. The figure is arithmetic, not a report. Commit admits exactly one value, the standing accumulator (the running total of the process&rsquo;s payments) plus the new payment, so each seller&rsquo;s bond is fixed by what the two parties signed. The schedule is constitutive: it holds on every order, with no other terms admitted.
                </PaperRun>
                <p>
                    At the root nothing has accumulated ahead of the order, so <Math>{"G = P"}</Math> and the two bonds coincide. Below the root more value has accumulated through the order, and that value is the most a holdout there could keep. The seller&rsquo;s bond is then the larger of the two. Along the process&rsquo;s sequence of orders a seller&rsquo;s bond never falls (Figaro 2026, Corollary 2).
                </p>
                <PaperRun title="Resolve: buyer dominance with atomic resolution.">
                    Only the root buyer may resolve, and resolution is atomic: every active order in the process resolves together or none does. Resolution is the buyer&rsquo;s judgment that what it contracted for arrived; the Core holds no test of performance and admits no report of delivery. It is terminal: a resolved process cannot be reopened. An unresolved process is a position the parties hold, with no clock running, until the buyer closes it. A buyer that loses its key strands every bond in its process unless an arrangement installed on its wallet while it still held the key can resolve for it; the arrangement is the wallet&rsquo;s, never the mechanism&rsquo;s.
                </PaperRun>
                <PaperRun title="Why cooperation is a Nash equilibrium, twice over.">
                    After performance, resolving is strictly better for the buyer than never resolving, <Math>{"0"}</Math> against <Math>{"-\\sum_i P_i"}</Math>, with no assumption about the seller: the buyer holds what arrived either way, and withholding only leaves its own bond locked. It is the one unconditional anchor. Given the buyer&rsquo;s plan to resolve once every seller has performed and not before, and given that its co-sellers (the other sellers of the process) perform, performing is each seller&rsquo;s strict best reply, <Math>{"+P_i"}</Math> against at most <Math>{"-G_i"}</Math> for never performing. The first Nash equilibrium is between the importer and each seller: the seller performs, and the importer resolves once it has. The second is among the sellers: each performs because the others do, since the payment and bond of each depend on them all, and each has reason to press whoever holds out, a co-seller or the importer (Figaro 2026, Theorems 3 and 4, Corollary 3). The comparisons hold for parties beyond each other&rsquo;s coercive reach (Figaro 2026, Theorems 1 and 3).
                </PaperRun>
                <p>
                    The deterrent is computed with what a defector keeps, because value passes off-chain. A seller that walks away keeps at most <Math>{"G"}</Math>, and less where its contribution is a service not yet rendered. Against its locked <Math>{"2G"}</Math> it then stands at best at <Math>{"-G"}</Math>, where performing would have left it at <Math>{"+P"}</Math>. A bond equal to the value at the order would be exactly canceled by the taking (Figaro 2026, Definition 7 and the remark after it); the second <Math>{"G"}</Math> is what makes the taking cost. No call consumes a bond, so the standoff ends in performance and resolution, never in destruction. Given the sellers&rsquo; reply, before performance the buyer keeps the process open rather than resolving at once, which is terminal at <Math>{"-\\sum_i P_i"}</Math>. The sellers&rsquo; reply and the buyer&rsquo;s waiting are the two parties&rsquo; best-response checks against one profile, verified jointly: they are the fixed point, and the anchor stands outside it.
                </p>
                <PaperRun title="The boundary the Core keeps.">
                    The chain holds fingerprints: the bonds, the accumulator, each agreement&rsquo;s merkle root, and attestations as content hashes bound to their orders. It never holds the terms. A container that moved, a seal that held, a berth that was worked: none of it is visible to the Core. The composition of Section 4 is therefore an arrangement of attestations <em>about</em> a world the Core cannot see, resolved by a buyer who judges it.
                </PaperRun>
                <PaperRun title="Disagreement, remedy, and forums.">
                    Where an order&rsquo;s performance is late, short, damaged, or contested, the Core decides nothing. The parties decide it between themselves <em>while the process stands open</em>, and the remedy is a plain transfer. A seller that cannot perform sends the buyer the payment it stands to receive, so at resolution it receives back only what it sent, its bond is refunded, and the buyer is whole. A forum the parties named, or any forum that would hear them anyway, may rule on the open process&rsquo;s data and on whatever the parties bring it. No forum can resolve, because resolution is the buyer&rsquo;s alone, and no ruling reaches a balance the Core holds. This absence of direct enforcement is what lets a forum compose without touching the comparisons above. Resolution is terminal, so a buyer with a live complaint resolves after the complaint is answered.
                </PaperRun>
                <PaperRun title="Where operating costs sit.">
                    Where do bunker fuel, terminal handling, chassis time, and reefer (refrigerated container) power enter this accounting? They sit outside it. The Core pulls bonds at commit, transfers payments and refunds bonds at resolution; what a provider spends to move the box is the operating asset&rsquo;s own expenditure, which the Core neither observes nor resolves. The Core asks of a provider only that its wallet hold enough to bond the order it quotes. A carrier whose balance cannot cover its bonds leaves the market by ordinary commercial arithmetic, not by any act of the Core.
                </PaperRun>
            </PaperSection>

            <PaperSection title="4. The Process Design">
                <p>
                    The composition has two layers, and the argument depends on keeping them apart. The <em>organizational handoff chain</em> is how the container physically moves through the sellers, documented by attestations. The <em>commit sequence</em> is what the Core sees: a linear series of dual-signed commits, every one to the same root buyer, extending one monotonic accumulator. The resolution state holds no parent and no child. Which agreement follows which is named in the process design. Each agreement built from it commits at signing the orders its own order follows, a leaf of the agreement&rsquo;s own form that checkout writes from the design, not a composed clause; whoever reads the data reconstructs the graph off-chain.
                </p>
                <PaperRun title="The composition is published.">
                    Clauses are composed into six registered agreements, one per seller, and the six agreements into one published process design. The agreements, each signed at checkout as one order, are the shipper&rsquo;s, the pre-shipment inspection service&rsquo;s, the freight forwarder&rsquo;s, the reefer ocean carrier&rsquo;s, the customs agent&rsquo;s, and the destination drayage&rsquo;s (the short road haul from the port), all sellers to one root buyer, the importer. The published process design runs end to end on the bond schedule of Section 3, and the importer&rsquo;s one resolution closes every order together. A run demonstrates the mechanics; it is not evidence of independent carriers, ports, or agents operating the process design.
                </PaperRun>
                <PaperRun title="The organizational handoff chain.">
                    A canonical international flow, with the sellers made explicit:
                </PaperRun>
                <CodeBlock>{HANDOFF_CHAIN}</CodeBlock>
                <p>
                    Marine insurance and, on the documentary-credit route of the next paragraphs, letter-of-credit issuance are sold off the cargo line. The insurer and the issuer are sellers in the same process without owning a physical handoff. Variations such as rail for the inland leg, extra consolidation points, or transshipment ports follow the same pattern with the divisions shifted to the route.
                </p>
                <PaperRun title="The commit structure.">
                    Every order&rsquo;s buyer must be the process&rsquo;s root buyer, and at this perimeter the root buyer is the party that buys at the relevant tier. Depending on the Incoterm (the ICC&rsquo;s trade term allocating cost and risk between seller and buyer), that is the importer, the consignee, a forwarder acting for the importer, or in seller-arranged shipments the shipper itself. We use the importer as the running case; the apparatus is the same with any of the others. A wallet that offers discovery, curation, or brokerage around the shipment can sell those services, but it cannot sit between the importer and the operational sellers, because no order inside the process has any buyer but the root buyer.
                </PaperRun>
                <p>
                    The commits state who the importer pays and how much, in the sequence of Section 5&rsquo;s table. They run from the shipper and the marine insurer, through the forwarder, the NVOCC, the origin inland carrier, the inspection service, the two port authorities, the ocean carrier, the customs agent, and the customs authority, to the destination inland carrier and the letter-of-credit issuer. The shipper&rsquo;s order carries the cargo&rsquo;s invoice value, the insurer&rsquo;s the cover where the importer buys it, and the authority&rsquo;s the import duty. The commits are independent of who hands the container to whom. The importer alone resolves, on receipt at the agreed delivery point.
                </p>
                <p>
                    The goods&rsquo; price reaches the exporter by one of two routes, and they are alternatives. On the invoice route, where the Incoterm puts the invoice on the import side, the shipper&rsquo;s order carries it. On the documentary-credit route, the credit pays the exporter off-chain against documents. The shipper then has no order in the process, since an order needs a payment above zero, and the letter-of-credit issuer sells the importer its charge as an order of its own. The root is then the first order committed: the insurer&rsquo;s in the table&rsquo;s sequence, or the forwarder&rsquo;s where the importer buys no cover.
                </p>
                <DesignGraphCollapseFigure
                    idPrefix="after-tradelens-design-collapse"
                    designHeading="The organizational handoff chain"
                    designNodes={[
                        { label: "shipper (origin)" },
                        { label: "freight forwarder + NVOCC" },
                        { label: "origin inland leg" },
                        { label: "inspection service" },
                        { label: "port of loading" },
                        { label: "ocean carrier" },
                        { label: "port of discharge" },
                        { label: "customs agent + authority" },
                        { label: "destination inland leg" },
                        { label: "consignee (importer)" },
                        { label: "marine insurer", branch: true },
                        { label: "LC issuer", branch: true },
                    ]}
                    commitOrder={[
                        "importer → shipper",
                        "importer → marine insurer",
                        "importer → freight forwarder",
                        "importer → NVOCC",
                        "importer → origin inland carrier",
                        "importer → inspection service",
                        "importer → port-of-loading authority",
                        "importer → ocean carrier",
                        "importer → port-of-discharge authority",
                        "importer → customs agent",
                        "importer → customs authority",
                        "importer → destination inland carrier",
                        "importer → LC issuer",
                    ]}
                    rootBuyerLabel="Importer"
                    topologyNote={[
                        "The edges each agreement commits at signing, written from the design",
                        "as a leaf of its own form, not a clause; reconstructed off-chain.",
                    ]}
                    figureTitle="The handoff graph at the design layer, and the commit sequence the Core sees"
                    figureDesc={
                        "On the left, the organizational handoff chain: ten operational nodes " +
                        "from shipper to consignee, plus two sellers, the marine insurer " +
                        "and the letter-of-credit issuer, branching off the cargo line. On the " +
                        "right, what the Core holds: thirteen dual-signed commits in one linear " +
                        "sequence, each to the importer as root buyer, extending one monotonic " +
                        "accumulator. No parent, child, or branch is held in resolution state."
                    }
                    caption={
                        <>
                            The branch on the left is real and is documented by attestations; the
                            Core is blind to it.
                        </>
                    }
                />
                <PaperRun title="Granularity is a design choice.">
                    The same shipment can be composed coarsely, with the forwarder absorbing inland, port, and ocean legs into one agreement, or finely, with each seller an agreement of its own. The Core sees only commits and reifies no tier or aggregation. Both Nash equilibria are invariant to the choice in their form, since every order is bonded on the same schedule. They are not invariant in magnitude, because a seller&rsquo;s bond is the accumulator at its own order and so depends on what was committed ahead of it. The bonded interest each seller holds in a peer&rsquo;s performance (the payment it waits on plus its locked bond, Section 5), <Math>{"P_i + 2G_i"}</Math>, varies with the number of sellers and the places of their orders in the process. The six-agreement published process design and the thirteen-order enumeration are two points on that axis; we develop the fine-grained one because its many sellers are the substance of the TradeLens perimeter.
                </PaperRun>
                <PaperRun title="Per-agreement clauses.">
                    Every agreement composes the commerce clause, which lists what the order&rsquo;s payment buys. The payment itself is the commitment&rsquo;s own, and no particular clause is required. Beside it, each agreement carries the clauses its role needs; Section 6 states what each clause commits.
                </PaperRun>
                <ul className="space-y-2 list-disc pl-6 text-sm">
                    <li><em>Shipper</em>: the cargo clause with the shipment&rsquo;s measures; the Incoterms 2020 clause for the rule and named place; the chain of custody clause, which opens the seal regime; the acceptance-criteria clause fixing the basis on which the importer receives; the geolocation clause; optionally an emissions clause for manufacturing emissions.</li>
                    <li><em>Freight forwarder</em>: the merchant process-event clause for its coordinating role; geolocation for the consolidation point; a handoff with its proximity policy where the forwarder takes physical receipt.</li>
                    <li><em>NVOCC</em>: the merchant process-event clause, whose evidence reference carries the bill issued for the shipment, a per-shipment instrument that is never a design fill; the consent clause, binding the parties by content hash to the house bill&rsquo;s standard terms, which the designer affixes. Where a sale moves the bill, the property-transfer stage of Section 6 carries its fingerprint.</li>
                    <li><em>Origin and destination inland carriers</em>: the courier process-event clause, whose arrived-at-pickup and arrived-at-drop-off events mark the leg; one handoff on each carrier&rsquo;s order with its proximity policy; geolocation for origin and destination; on a road leg that needs one, the freight-class clause.</li>
                    <li><em>Inspection service</em>: the merchant process-event clause for its coordinating role; the acceptance-criteria clause, against which the inspector files its outcome on its own order; optionally the inspection report, as the evidence reference of the outcome it files under the acceptance-criteria clause.</li>
                    <li><em>Port-of-loading and port-of-discharge authorities</em>: the payment for terminal handling and gate access; one handoff on each authority&rsquo;s order with its proximity policy; chain of custody events at each port.</li>
                    <li><em>Ocean carrier</em>: the courier process-event clause over the voyage, with any reported positions inside the evidence its events reference; one handoff with its proximity policy; chain of custody events through the voyage; geolocation for the leg&rsquo;s endpoints; an emissions clause for voyage emissions; for reefer cargo, the cold-chain clause.</li>
                    <li><em>Customs agent</em>: the payment for entry filing; the merchant process-event clause; the consent clause binding the parties to the pinned filing-terms document.</li>
                    <li><em>Customs authority</em>: the import duty is this order&rsquo;s payment, transferred to the authority&rsquo;s wallet at resolution with every other payment. The sovereign decision whether the cargo clears stays off-chain; Section 9 treats the two functions.</li>
                    <li><em>Marine insurer</em>: the premium is the payment, and the insurer&rsquo;s bond is the ordinary deterrent of Section 3. Its underwriting capacity lives off-chain in the policy.</li>
                    <li><em>Letter-of-credit issuer</em>, on the documentary-credit route: the issuer&rsquo;s charge is the payment, and its <Math>{"2G"}</Math> bond is the ordinary deterrent, not a measure of its credit. The documentary-credit terms live off-chain.</li>
                </ul>
                <p>
                    Each order&rsquo;s agreement also carries one reserved leaf, its <em>provenance</em>: the agreement hash of the registered agreement the order instantiates and the hash of the process design. Checkout writes it from the process design instantiated; it is part of the format, not a term the parties negotiate. Through the provenance leaf of a process&rsquo;s first order, the resolved process is counted, after it resolves, as one use of the process design that leaf names, and each of its sellers is counted once toward that process design&rsquo;s breadth. No clause and no registered agreement is counted, and their designers earn nothing from the reserve. The designer of the process design is rewarded by that counted use.
                </p>
                <PaperRun title="Sub-procurement runs in separate processes.">
                    Each seller&rsquo;s own procurement, such as the carrier&rsquo;s fuel, crew, and maintenance or the forwarder&rsquo;s staff, is a separate process in which that provider is the root buyer. The carrier that sells into the importer&rsquo;s process buys its bunkers in a process of its own. The Core does not link those processes, and nothing requires it to: each resolves on its own, and anything that must coordinate with the shipment enters the shipment&rsquo;s process as one more order. A process carries as many orders as the network can resolve in one call, which is far more than any shipment here needs.
                </PaperRun>
            </PaperSection>

            <PaperSection title="5. The Sellers&rsquo; Bonds Outgrow the Buyer&rsquo;s, and a Slip Binds Every Seller">
                <p>Every order of the shipment is bonded on the schedule of Section 3, and this section works out what that schedule sums to across one process. The last seller&rsquo;s bond is twice the shipment&rsquo;s full landed value, because its order is the last to add to the accumulator. What the bonds do when one order slips follows from atomic resolution alone.</p>
                <PaperRun title="A worked example.">
                    Take a stylized $1,000 shipment with a cargo invoice of $700, imported under a 5% duty on the declared CIF (cost, insurance, and freight) value, with the importer as root buyer. The table traces one commit sequence, the one Section 4 lists.
                </PaperRun>
                <PaperScroll className="my-4">
                    <table className="text-sm border-collapse w-full">
                        <thead>
                            <tr>
                                <th className={`${PAPER_CELL} text-left font-semibold text-ink-heading`}>Seller (commit sequence)</th>
                                <th className={`${PAPER_CELL} text-right font-semibold text-ink-heading`}><Math>{"P_i"}</Math></th>
                                <th className={`${PAPER_CELL} text-right font-semibold text-ink-heading`}><Math>{"G"}</Math> after</th>
                                <th className={`${PAPER_CELL} text-right font-semibold text-ink-heading`}>Importer <Math>{"2P_i"}</Math></th>
                                <th className={`${PAPER_CELL} text-right font-semibold text-ink-heading`}>Seller <Math>{"2G"}</Math></th>
                            </tr>
                        </thead>
                        <tbody>
                            {[
                                ["Shipper (cargo, root)", "$700", "$700", "$1,400", "$1,400"],
                                ["Marine insurer", "$15", "$715", "$30", "$1,430"],
                                ["Freight forwarder", "$30", "$745", "$60", "$1,490"],
                                ["NVOCC (house bill of lading)", "$15", "$760", "$30", "$1,520"],
                                ["Origin inland carrier", "$20", "$780", "$40", "$1,560"],
                                ["Inspection service (pre-shipment)", "$10", "$790", "$20", "$1,580"],
                                ["Port-of-loading authority", "$25", "$815", "$50", "$1,630"],
                                ["Ocean carrier", "$60", "$875", "$120", "$1,750"],
                                ["Port-of-discharge authority", "$25", "$900", "$50", "$1,800"],
                                ["Customs agent", "$20", "$920", "$40", "$1,840"],
                                ["Customs authority (import duty)", "$39", "$959", "$78", "$1,918"],
                                ["Destination inland carrier", "$25", "$984", "$50", "$1,968"],
                                ["LC issuer (documentary credit)", "$16", "$1,000", "$32", "$2,000"],
                            ].map((row) => (
                                <tr key={row[0]}>
                                    <td className={PAPER_CELL}>{row[0]}</td>
                                    <td className={`${PAPER_CELL} text-right`}>{row[1]}</td>
                                    <td className={`${PAPER_CELL} text-right`}>{row[2]}</td>
                                    <td className={`${PAPER_CELL} text-right`}>{row[3]}</td>
                                    <td className={`${PAPER_CELL} text-right`}>{row[4]}</td>
                                </tr>
                            ))}
                            <tr className="font-semibold text-ink-heading">
                                <td className={PAPER_CELL}>Total bond locked across the process</td>
                                <td className={`${PAPER_CELL} text-right`}>&mdash;</td>
                                <td className={`${PAPER_CELL} text-right`}>&mdash;</td>
                                <td className={`${PAPER_CELL} text-right`}>$2,000</td>
                                <td className={`${PAPER_CELL} text-right`}>$21,886</td>
                            </tr>
                        </tbody>
                    </table>
                    <p className="text-xs text-ink-muted mt-2 leading-relaxed">
                        Stylized bonds per commit for a shipment with $1,000 total process value, the importer as root buyer. The import duty ($39, rounded from 0.05 &times; $775 = $38.75) is 5% of the declared CIF value ($775 = $700 cargo + $15 marine insurance + $60 ocean freight). <Math>{"G"}</Math> is the accumulator as the row&rsquo;s own commit leaves it, so each seller&rsquo;s bond is twice a figure that already includes its own payment. The table draws both routes for the goods&rsquo; price, the shipper&rsquo;s invoice and the letter-of-credit issuer&rsquo;s order, to show every kind of agreement the composition admits, and its totals are the table&rsquo;s as drawn. A single process uses one route: it carries the shipper&rsquo;s row or the issuer&rsquo;s row, never both. Per-order payments are illustrative; magnitudes vary with cargo, route, tariff, and arrangement.
                    </p>
                </PaperScroll>
                <p>
                    The importer&rsquo;s aggregate bond, <Math>{"2\\sum_i P_i"}</Math>, is exactly twice the total process value by construction, whatever the granularity or route: here $2,000. The sellers&rsquo; aggregate, <Math>{"2\\sum_i G_i"}</Math>, is $21,886, nearly eleven times the importer&rsquo;s. It is super-linear <em>in the number of orders at fixed per-order payments</em>: for <Math>{"n"}</Math> orders of equal payment it is exactly <Math>{"(n+1)"}</Math> times the total process value. Held to a fixed number of orders, it grows only linearly with the total value. So adding orders, for a transshipment port, an inland carrier, or an inspection, widens the ratio between the two sides; raising the cargo&rsquo;s invoice value does not.
                </p>
                <p>
                    What does it cost a seller in a low-margin trade to keep that many tokens locked? The ocean carrier locks $1,750 to earn $60, and those tokens stay locked for as long as the process stands open, until the importer resolves. The cost is the time value of the locked tokens; beside gas, it is all the mechanism costs a party. It is also what buys the promise before the work: the second <Math>{"G"}</Math> is what makes the taking cost (Section 3).
                </p>
                <PaperRun title="A slip puts every seller in one position.">
                    When a slip occurs, such as a damaged container, a congestion delay, a customs hold, a documentary discrepancy, or a cold-chain breach, atomic resolution puts every seller in the same position: nobody is paid until the importer resolves. The arithmetic of that position is exact and readable from the data. A seller that has already performed holds a bonded interest of <Math>{"P_i + 2G_i"}</Math> in another&rsquo;s performance: the payment it waits on, plus its whole bond, which stays locked after it has parted with the goods. One that has not yet performed holds one of at least <Math>{"P_i + G_i"}</Math>, since it still holds what is in its hands. Every seller therefore holds a computable, bonded interest in every other seller&rsquo;s performance, from the resolution rule alone, among strangers, on the first shipment (Figaro 2026, Theorem 4).
                </PaperRun>
                <p>
                    That bonded interest makes remedy among the process&rsquo;s sellers the cheaper path for any seller whose share of the remedy is smaller than its bonded interest. The condition is that the importer withholds resolution until the slip is made good. The reason is that each seller&rsquo;s alternative is a position only resolution ends. Sellers that take the path would place the larger share on the party whose performance failed, ask less or nothing of unaffected sellers, and put the importer right. They would do it before the importer resolves and <em>before</em> any forum, insurer, or regulator is engaged.
                </p>
                <p>
                    The rule fixes the interest and its size, not a course of conduct: whether co-sellers press the failing party, arrange a substitute, or wait is behavior we do not model. Nor does the interest supply knowledge. Which unit caused the slip is not in the data, since performance is off-chain, so identifying it remains the parties&rsquo; work. The sellers of one shipment neither select nor monitor one another, and each bond is posted against its own order. The coupling comes from atomic resolution, not from any shared obligation among sellers.
                </p>
                <PaperRun title="Across repeat shipments.">
                    Does the pressure compound over time? The Core carries nothing from one process into the next and scores no one. What a later counterparty can read is the public data earlier processes left. A wallet&rsquo;s <em>resolution history</em> is the public summary of the resolved processes it was a party to and the attestations it carries. It is derived from the chain&rsquo;s events at read time, never stored and never a score.
                </PaperRun>
                <p>
                    A wallet can manufacture such a history by trading with itself. Nothing forbids one wallet, or two wallets of one operator, from being buyer and seller of an order. A counterparty weighing the history weighs that. A provider whose failures repeatedly draw its co-sellers into remedies likely becomes measurably expensive to stand beside. The reason is that the bonded interest a port or carrier takes on by committing alongside it is arithmetic available before it signs. The judgment is the parties&rsquo;, made outside the Core.
                </p>
            </PaperSection>

            <PaperSection title="6. Clauses">
                <p>
                    The composition needs no new clause: every clause it composes is published, including a canonical account of the seal. Each clause states what it commits at signing and, where it has one, its witness stage: the shape of the evidence a party attests under the clause while the process is open.
                </p>
                <ul className="space-y-2 list-disc pl-6 text-sm">
                    <li><em>Commerce</em>: the line items the order&rsquo;s payment buys, on every agreement. The payment and the token are the commitment&rsquo;s own, and the clause restates neither.</li>
                    <li><em>Cargo</em>: the shipment&rsquo;s measures, namely gross and net mass, volume, packaged dimensions, packaging type and count, and the marks.</li>
                    <li><em>Geolocation</em>: the order&rsquo;s origin and destination under a declared geocode standard, committed at signing. It has no witness stage and reports no positions.</li>
                    <li><em>Handoff</em>: the kinds of physical exchange the agreement admits, one or more of four: face to face, an agreed drop point, a parking area, or a locker. It names no place and has no witness stage. An agreement carries at most one handoff. A seller that touches the cargo more than once either names the handoff that matters to the parties, with its other movements as process events, or the leg is composed as several agreements, each with its own handoff. The published composition takes the first course: one handoff on the carrier&rsquo;s agreement, one on the drayage agreement, none on the other four, the shipper&rsquo;s included.</li>
                    <li><em>Proximity policy</em>: nested under the handoff, the device-detection ranges that count as the two sides of the exchange being together, committed at signing: a shared Wi-Fi network, Bluetooth range, ultra-wideband ranging, or a near-field communication (NFC) tap. Its witness stage holds the range the exchange was detected in, with an optional evidence reference. It witnesses that the two sides&rsquo; devices met, not that the container moved. The two sides are the party that hands the container over and the party that takes it, who need not be the order&rsquo;s buyer and seller: at the port of discharge the ocean carrier hands the container to the destination drayage, and on the drayage order the consignee may take it.</li>
                    <li><em>Chain of custody</em>: the seal regime and its events, treated below.</li>
                    <li><em>Cold chain</em>: the temperature class, the agreed window in whole degrees, the recording interval, and the monitoring standard, committed at signing; the observed minimum and maximum over each period, filed as the witness stage.</li>
                    <li><em>Freight class</em>: a declared class under the National Motor Freight Classification, a road classification, composed where a road leg needs one. No clause in the set declares a class for the ocean leg.</li>
                    <li><em>Acceptance criteria</em>: the basis on which goods or work are accepted, which an inspector attests against and the importer&rsquo;s receipt refers to, with the outcome filed as the witness stage. Resolution is never conditioned on it; it is the shared reference a conformity argument is conducted in.</li>
                    <li><em>Emissions</em>: a free-form accounting methodology (GHG Protocol, ISO 14064, PAS 2050, EN 16258, or any other), with measured grams CO&#8322;e filed as the witness stage. In the published composition it sits on the ocean carrier&rsquo;s agreement, the leg that dominates a container&rsquo;s emissions.</li>
                    <li><em>Merchant and courier process events</em>: a pair of event logs, each event carrying an optional evidence reference. The merchant log, for coordinating roles such as the forwarder, inspector, and customs agent, has three events: preparation started, ready for pickup, handed off. The courier log, for transport roles, has five: en route to pickup, arrived at pickup, in transit, arrived at drop-off, completed. Neither has a value for loading, discharge, or a vessel position, so a voyage&rsquo;s positions reach the data only inside the evidence document an event references.</li>
                    <li><em>Consent</em>: the parties&rsquo; signatures binding them to off-chain documents the designer affixed by content hash, with no stage of its own; used on the customs agent&rsquo;s agreement for the filing terms and on the NVOCC&rsquo;s for the house bill&rsquo;s standard terms.</li>
                    <li><em>Incoterms 2020</em>: the declared rule and its named place, treated below.</li>
                </ul>
                <p>
                    Three clauses are composed for the whole process design and sit in its own tree, in the process design&rsquo;s terms leaf, whose content is the clauses composed for the whole design. Every agreement signed under the process design has them as clause leaves of its own. None of the three puts anyone on the resolution path.
                </p>
                <p>
                    The <em>applicable-law</em> clause names the governing law, the forum, and optionally a language. All three are the buyer&rsquo;s choice at checkout, made once for every agreement of the process. The <em>arbitration</em> clause names a decentralized forum, which the clause the designer chose fixes. The buyer chooses at checkout the subcourt (the forum&rsquo;s panel for one kind of dispute) and the minimum number of jurors. A named forum has no more power to resolve than an unnamed one; naming it in advance fixes the forum.
                </p>
                <p>
                    The <em>property-transfer</em> clause names the transfers of property the design anticipates, such as a cargo sold in transit or title passed to the letter-of-credit bank. It gives each party a stage at which to attest a transfer they agree while the process is open. The stage holds four parts: the event in the parties&rsquo; words; the fingerprint of the transferable instrument through which it happened, when there is one; the transfers among the parties that net the committed payments to the positions they agreed; and the fingerprint of the revised terms. Whether the parties&rsquo; attestations agree is derived when read, never stored.
                </p>
                <PaperRun title="The chain of custody clause.">
                    Container seals are ocean shipping&rsquo;s integrity mechanism: a numbered seal is applied at stuffing and broken only at a customs examination or at destination. Carrier, ports, customs, and consignee all need one canonical account of when it was applied, when it was inspected intact, and whether it was ever breached. At signing the clause commits the <em>regime</em>: a free-form reference to the integrity scheme the parties follow, such as a high-security bolt seal, a tamper-evident bag, or a wagon seal, with the unit&rsquo;s identifier where one is assigned. At runtime it carries one witness-stage attestation per event: <em>applied</em>, <em>inspected intact</em>, <em>transferred</em>, <em>breached</em>, or <em>removed</em>. Each event carries the unit identifier, the seal identifier where the scheme uses one, when it occurred, optionally where, and optionally a reference to evidence such as a photograph. An authorized removal is <em>removed</em>; an unauthorized one is <em>breached</em>.
                </PaperRun>
                <p>
                    Two design choices in the clause are worth drawing out, because a specification easily goes wrong at both. First, there is no attesting-inspector field. A party attests for itself, and the wallet that files an attestation is part of the attestation; a field restating it would be a second, forgeable copy of a fact the data already holds authenticated. Second, the scheme is a free-form reference to an external standard, not a value from a closed list. A sealed container, a courier bag, and a wagon seal are therefore the same clause under different regimes, and a regime nobody has specified yet needs no new clause. Continuity, gaps between events, and what a breach leaves each party standing to lose are derived at read time from the witnessed events against the committed regime, and none of it is stored.
                </p>
                <PaperRun title="Customs clearance without a clearance clause.">
                    The composition carries no clause for the authority&rsquo;s clearance determination, and the reason is a design judgment. The customs agent attests its work through the merchant process events and their evidence references, and the parties bind themselves to the filing terms by content hash through the consent clause. That is what an agent can honestly attest: what it filed, when, and under which terms. It stops short of putting a sovereign determination into a clause a commercial party signs. A clause for the determination is worth composing only where the authority attests for itself, and any designer may register one permissionlessly without touching the Core or any clause in use.
                </PaperRun>
                <PaperRun title="The Incoterms 2020 clause.">
                    Three of the Incoterms&rsquo; assumptions do not carry over to the bonded schedule, because their semantics were written for a world without bonds. Incoterms, published by the International Chamber of Commerce, are the trade&rsquo;s vocabulary for cost allocation and risk-transfer points across a shipment. The 2020 edition has eleven rules: EXW, FCA, CPT, CIP, DAP, DPU, DDP, FAS, FOB, CFR, and CIF (ICC 2019). The interpretive tradition is older than the edition and turns over with it; the guide to the 2010 edition reads a rule set DPU had not yet entered (Ramberg 2011). The vocabulary stays useful shared reference.
                </PaperRun>
                <p>
                    <em>The bond has no risk-transfer point.</em> Incoterms say risk passes from seller to buyer at a point X. It still passes there between the shipper and the importer, the parties to the order whose agreement names the rule, as a term of that agreement read in the ICC&rsquo;s text. What passes at X is no bond: no event, attestation, or call discharges one, and a seller&rsquo;s bond stays locked until the buyer resolves the whole process. The proximity witness on the handoff at X is evidentiary: it is what the buyer&rsquo;s judgment of performance turns on at that boundary, and what a forum would be shown if the parties disagreed about where the goods were. The reading that survives is &ldquo;the attestation at X is what the parties agreed would evidence performance at X&rdquo;. The Incoterm keeps its operational function, telling the parties who arranges carriage, who arranges insurance, and where the goods change hands.
                </p>
                <p>
                    <em>The bond bears no risk of the goods.</em> Incoterms distinguish who pays for transport from who bears risk during it. Here the two have different homes. Who pays for a leg is the schedule&rsquo;s term: the buyer of that leg&rsquo;s order. Who bears loss of the goods is the Incoterm&rsquo;s term on the shipper&rsquo;s order. The bond sizes each party&rsquo;s deterrent on both sides of every order and never bears the goods&rsquo; risk. A genuinely separate obligation, such as seller-arranged insurance, is composed as a parallel agreement with the insurer as its seller.
                </p>
                <p>
                    <em>Resolution belongs to the buyer.</em> Incoterms presuppose good-faith resolution between the parties. The bonds give each party its own reason for it, for parties beyond each other&rsquo;s coercive reach. Only the buyer can resolve. The courts the terms usually travel with keep their function as forums the parties name in their agreement, ruling while the process stands open and informing the remedy before the buyer resolves.
                </p>
                <p>
                    The clause therefore commits exactly two things: the declared rule, one of the eleven, and the named place every rule requires, in the standard&rsquo;s own citation form. It encodes no per-rule semantics, since the canonical text is the ICC&rsquo;s, and it does not duplicate the coordinates, which the geolocation clause on the same agreement supplies. A later ICC edition is a new clause, registered under the hash of its own specification, beside this one. Which rules map directly onto the bonded schedule and which need parallel agreements is analysis against the mechanism, not something the clause computes.
                </p>
                <PaperRun title="Clauses the process design does not include.">
                    The process design has no clause for bonding orders in different tokens, because the Core holds every order of a process in one token and the 2:1 comparison holds only within it. It has no force-majeure exit, because the Core has no call that would execute one; an outside event is squared by transfers before resolution. It has no transferability clause inside commerce, for the reasons Section 7 gives.
                </PaperRun>
            </PaperSection>

            <PaperSection title="7. A Bill of Lading Changes Hands Outside the Process">
                <p>
                    The bill of lading is the carrier&rsquo;s receipt for the cargo, the contract of carriage, and, when negotiable, a document of title. Whether the right to receive cargo can pass mid-voyage from the original consignee to a new one matters because cargo is often sold in transit, and the legal artifact of that sale is endorsement of the bill.
                </p>
                <p>
                    The Core does not support substituting a party within an order. Three properties each rule it out: the root buyer is fixed at the first commit and is the buyer of every order; the parties to each commitment are fixed at commit; and the Core has no call for a unilateral exit from a bonded order. A literal endorsement inside the process would need one of the three to bend, and none does.
                </p>
                <PaperRun title="The endorsement is an event outside the process.">
                    The substitution the Core refuses and the trade the parties want are different things. The sale is agreed outside the protocol, under the instrument the law recognizes. The importer, as the buyer of the process, is the party that agrees to it. The sellers&rsquo; assent is not asked, because the cargo is the importer&rsquo;s to sell and the process&rsquo;s terms are not what is sold. Ownership does not pass while the process stands, because the sale&rsquo;s instrument sets it to pass at resolution. The bonds are tokens and reference no goods.
                </PaperRun>
                <p>
                    What remains inside the process is the allocation of payments across a schedule already signed, squared before the buyer resolves like any other outside event. The sellers make the sale possible: each sends the buyer, before resolution, the whole or the part of its committed payment that answers to what the buyer will not receive. What the sellers agree is the transfer, each attesting it against its own order under the property-transfer clause, in the four parts Section 6 states. The data therefore shows why the transfers happened. The buyer then resolves the committed schedule atomically, every bond is refunded, and ownership passes to the new owner: one bond cycle, no early resolution, no party substituted.
                </p>
                <p>
                    Both Nash equilibria survive the netting, for parties beyond each other&rsquo;s coercive reach. Every bond stays locked through the negotiation, so what each party has locked is unchanged while the transfers are agreed. Once the transfers are collected, resolving is still strictly better for the buyer: withholding would keep amounts bounded by the payments while its own bond of twice them stays locked. The pressure that makes the original schedule credible is the pressure that makes its reallocation credible.
                </p>
                <PaperRun title="What this gives the new owner.">
                    No transferable right is minted inside the protocol. The new owner never becomes a party to the process. What it does after resolution with its property is its own affair, under the same sellers or others in a process of its own, and it owes the sellers of this one nothing. Between the agreed sale and the resolution its protection is the ordinary legal layer, its instrument of sale, together with the process&rsquo;s committed data. The singular, controlled artifact remains the order, identified by the hash of its commitment and admitted exactly once; the endorsement chain lives beside it in law.
                </PaperRun>
                <PaperRun title="Order form and bearer form.">
                    The distinction between order-form bills, transferred by endorsement, and bearer-form bills, transferred by delivery of the instrument, does not change the treatment. Both pass title outside the protocol and leave the same question inside it: who is owed what against a signed schedule, which the transfers before resolution answer. Neither obtains an in-protocol right that circulates on its own. The trade is expressible; the circulating instrument is not.
                </PaperRun>
            </PaperSection>

            <PaperSection title="8. Comparison with Existing Approaches">
                <PaperRun title="TradeLens.">
                    TradeLens was a permissioned consortium ledger; the composition here runs on a permissionless bonded mechanism. TradeLens supplied shared visibility without resolution. The bonded composition supplies resolution, and visibility follows from the data each process leaves. TradeLens answered to IBM and Maersk; the Core&rsquo;s rules are fixed code that every wallet calls on the same terms.
                </PaperRun>
                <PaperRun title="CargoX.">
                    CargoX is a blockchain platform for transferring bills of lading and other trade documents, and states that it is guided by the provisions of the Model Law on Electronic Transferable Records (MLETR) of UNCITRAL, the United Nations Commission on International Trade Law (CargoX n.d.). It addresses transferability, which the bonded composition does not. The two compose: a shipper can carry an order&rsquo;s coordination in a process and the bill&rsquo;s transfer on CargoX, binding the document&rsquo;s standard terms through the consent clause and the issued document&rsquo;s fingerprint through an attestation.
                </PaperRun>
                <PaperRun title="TradeTrust.">
                    TradeTrust, a framework of Singapore&rsquo;s Infocomm Media Development Authority, provides open-source tools for verifiable and transferable trade documents, designed to comply with the MLETR (IMDA 2026). It composes in the same way as CargoX: a TradeTrust document is an off-chain artifact an order can bind by content hash.
                </PaperRun>
                <PaperRun title="MLETR.">
                    The MLETR is a legal framework rather than a platform (UNCITRAL 2017). It is not an alternative to the composition but a standard its data can be held against. Where the two meet is the transfer pattern of Section 7, and the absence of an in-protocol circulating right stated there is the limit of the meeting.
                </PaperRun>
                <PaperRun title="The architectural distinction.">
                    The bonded composition moves the coordination function from <em>a shared ledger maintained by a consortium</em> to <em>a mechanism a designer composes and participants sign into, order by order</em>. A carrier&rsquo;s decision shrinks from whether to ratify a competitor&rsquo;s gatekeeping to whether to sign one order on one shipment. The decision is made at the level of individual trade, not industry governance.
                </PaperRun>
            </PaperSection>

            <PaperSection title="9. Scope">
                <p>Four conditions bound the argument, beside the reach condition of Section 3.</p>
                <PaperRun title="Asset specificity at the port.">
                    Major ports are functional monopolies for berth windows, terminal capacity, and the infrastructure they provide, and carriers have little alternative at congested hubs. Does a near-monopolist port leave the buyer any leverage in choosing its seller? Little, where the route dictates the port. The composition still works there, with well-defined bonds and a clean resolution path, but it does not create price competition in port services where structure does not admit it.
                </PaperRun>
                <PaperRun title="Customs and sovereign authorities.">
                    A customs authority has two functions in the composition. As a seller of clearance service and the recipient of duty, it is a wallet on the same terms as any provider. The Core does not distinguish a tax from a fee for service, which is what lets an import duty and a drayage charge sit in one process as two ordinary orders. As the sovereign that decides whether goods clear, it acts in its own register, off-chain. The composition gives that decision data whose integrity anyone can check, namely what each party signed, against which order, and when; it does not replace the authority. Neither Nash equilibrium is claimed for that order. A customs authority holds coercive reach over the importer&rsquo;s cargo, so its order falls outside the reach condition of Section 3: the order locks and resolves like every other, and nothing in the theorem makes clearance the authority&rsquo;s best reply. The claim covers the orders of the commercial sellers, each beyond the importer&rsquo;s coercive reach and the importer beyond each of theirs.
                </PaperRun>
                <PaperRun title="Bonding at the small-shipper end.">
                    Do small shippers that hold no tokens to bond with face friction at commit? They do, and the answer is ordinary consolidation: a forwarder that consolidates small shippers&rsquo; cargo is itself the seller on the order, bonding its own deterrent on its own performance, and the small shippers are its off-chain customers on conventional terms. The bond is never outsourced or rented, because it deters only as its party&rsquo;s own; what aggregates is the commitment. The Core is agnostic about the denomination, so a forwarder bonds in whatever token the process uses.
                </PaperRun>
                <PaperRun title="Insurance and reinsurance.">
                    Marine insurance, P&amp;I (protection and indemnity) clubs, and the rest of shipping-risk underwriting keep operating on the objects they have always covered: the cargo, the hull, and third-party liability. What changes is the evidence those markets can read: a container arrives against signed, order-bound attestations rather than a contested paper trail. The chain proves of each attestation that it was signed, bound to its order, and when, never that it is true. What stands behind a seller&rsquo;s attestation is the buyer&rsquo;s choice to withhold resolution, with its own bond locked beside the seller&rsquo;s, until a false one is put right; after resolution it stays in the public data and in its signer&rsquo;s resolution history. Well-formed data does not prove a voyage happened, since parties acting together can produce it. Insurance composes by covering the cargo, never the bond: a policy that paid a party out while its own bond stays locked would cancel the deterrent the bond exists to be.
                </PaperRun>
            </PaperSection>

            <PaperSection title="10. Conclusion">
                <p>
                    On the reading TradeLens supports, consolidation under a rival is a request competitors refuse, and the bonded composition never makes it. The interest each of a shipment&rsquo;s sellers holds in the others&rsquo; performance is arithmetic on the accumulator, not trust in a controller: each seller bonds twice the value accumulated through its order, and one atomic resolution by the importer pays every seller and refunds every bond. What the composition leaves outside, namely the sovereign&rsquo;s decision, the port&rsquo;s market power, and the circulating title, stays where law and markets already hold it. The composition offers per shipment the coordination TradeLens sought by asking an industry to consolidate under one of its members, to parties who need agree on nothing but the shipment.
                </p>
            </PaperSection>
        </PaperLayout>
    );
}
