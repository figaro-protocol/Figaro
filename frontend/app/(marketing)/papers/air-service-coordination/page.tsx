import type { Metadata } from "next";
import { PAPER_CELL } from "@/components/papers/tableCell";
import { withOg } from "@/lib/shared/pageMetadata";
import {
    PaperLayout,
    PaperSection,
    PaperSubsection,
    PaperRun,
    PaperScroll,
} from "@/components/papers/PaperLayout";
import { Math } from "@/components/papers/Math";
import { ProcessTopologyFigure } from "@/components/figures/ProcessTopologyFigure";

export const metadata: Metadata = withOg({
    title: "Air Service as Coordinated Resource Markets — Figaro",
    description:
        "A journey read as coordination across resource markets — crew, aircraft, fuel, landing slots, catering, maintenance, ground handling — each provider a wallet bonded directly to the passenger in one process. Because only the passenger resolves, and resolution is atomic, every provider's payment and bond wait on every other provider's performance, so a provider whose share of a remedy costs less than what stays out of its reach while the process is held open holds its own reason to put the passenger right directly, before the passenger resolves. A ten-order worked example: the passenger bonds $500, the providers $3,512.",
});

export default function AirServiceCoordinationPaper() {
    return (
        <PaperLayout slug="air-service-coordination"
            title="Air Service as Coordinated Resource Markets"
            subtitle="An Industrial-Engineering Reading of the Bonded Architecture"
            author="Figaro"
            date="May 2026"
            watermark="Figaro Protocol · Preprint"
            abstract={
                <>
                    <p>
                        A domestic short-haul journey draws on seven resource markets at least: crew-hours, aircraft-time, jet fuel, landing slots, catering, maintenance hours, and ground handling. We read each provider as a wallet, the on-chain address of a real-world asset, bonded directly to the passenger in one process. The passenger is the buyer of every order. Each commit bonds both sides, so, for parties beyond each other&rsquo;s coercive reach, the passenger can count on each provider performing and each provider on the passenger resolving once every provider has. The passenger bonds twice the payment. Each provider bonds twice the value the process has accumulated through its order, which is the most a holdout at that order could keep. The later the order, the larger that value. Only the passenger resolves, and resolution pays every provider and refunds every bond at once.
                    </p>
                    <p>
                        Atomic resolution puts each provider&rsquo;s payment and bond behind every other provider&rsquo;s performance. A provider that has performed goes unpaid, and its bond of twice the accumulated value stays locked, while another&rsquo;s failure holds the process open. The provider cohort therefore holds its own reason to put the passenger right directly, before the passenger resolves and before a forum, an insurer, or a regulator engages. The reason holds wherever a provider&rsquo;s share of the remedy costs less than what stays out of its reach while the process is held open. In a stylized ten-order journey of $250, the passenger bonds $500 and the providers $3,512. The providers&rsquo; total depends on the sequence of commits: moving the $5 catering order to the front lowers it to $3,222, with nothing else changed. Public services enter as wallets too, as a declared thought experiment on which no result depends. Safety regulation, crew-labor protection, insurance, competition law, and passenger-protection regimes stay in place beside the process; what moves is the path a disruption&rsquo;s cost travels.
                    </p>
                </>
            }
            references={
                <>
                    <li>Airports Council International, International Air Transport Association, and Worldwide Airport Coordinators Group. 2025. <em>Worldwide Airport Slot Guidelines (WASG)</em>. Edition 4. Montreal and Geneva: ACI, IATA, and WWACG.</li>
                    <li>Christensen, Clayton M., Taddy Hall, Karen Dillon, and David S. Duncan. 2016. &ldquo;Know Your Customers&rsquo; &lsquo;Jobs to Be Done.&rsquo;&rdquo; <em>Harvard Business Review</em>, September 2016. Accessed October 20, 2026. https://hbr.org/2016/09/know-your-customers-jobs-to-be-done.</li>
                    <li>Council of the European Communities. 1993. <em>Council Regulation (EEC) No 95/93 of 18 January 1993 on common rules for the allocation of slots at Community airports</em>. <em>Official Journal of the European Communities</em> L 14 (January 22, 1993): 1&ndash;6.</li>
                    <li>European Parliament and Council. 2004. <em>Regulation (EC) No 261/2004 of the European Parliament and of the Council of 11 February 2004 establishing common rules on compensation and assistance to passengers in the event of denied boarding and of cancellation or long delay of flights, and repealing Regulation (EEC) No 295/91</em>. <em>Official Journal of the European Union</em> L 46 (February 17, 2004): 1&ndash;8.</li>
                    <li>FAA (Federal Aviation Administration). 2026a. &ldquo;Part 117&mdash;Flight and Duty Limitations and Rest Requirements: Flightcrew Members.&rdquo; In <em>Code of Federal Regulations</em>, title 14. Accessed October 18, 2026. https://www.ecfr.gov/current/title-14/part-117.</li>
                    <li>FAA (Federal Aviation Administration). 2026b. &ldquo;Part 119&mdash;Certification: Air Carriers and Commercial Operators.&rdquo; In <em>Code of Federal Regulations</em>, title 14. Accessed October 18, 2026. https://www.ecfr.gov/current/title-14/part-119.</li>
                    <li>FAA (Federal Aviation Administration). 2026c. &ldquo;Section 121.467&mdash;Flight Attendant Duty Period Limitations and Rest Requirements: Domestic, Flag, and Supplemental Operations.&rdquo; In <em>Code of Federal Regulations</em>, title 14. Accessed October 18, 2026. https://www.ecfr.gov/current/title-14/section-121.467.</li>
                    <li>Figaro. 2026. &ldquo;Asymmetric Bonding and Buyer Dominance: Two Composing Mechanisms for N-Party Coordination Among Strangers.&rdquo; Preprint. Accessed October 18, 2026. https://figaroprotocol.com/papers/asymmetric-bonding/.</li>
                    <li>Ghatak, Maitreesh. 1999. &ldquo;Group Lending, Local Information and Peer Selection.&rdquo; <em>Journal of Development Economics</em> 60 (1): 27&ndash;50. https://doi.org/10.1016/S0304-3878(99)00035-8.</li>
                    <li>Lan, Shan, John-Paul Clarke, and Cynthia Barnhart. 2006. &ldquo;Planning for Robust Airline Operations: Optimizing Aircraft Routings and Flight Departure Times to Minimize Passenger Disruptions.&rdquo; <em>Transportation Science</em> 40 (1): 15&ndash;28. https://doi.org/10.1287/trsc.1050.0134.</li>
                    <li>Stiglitz, Joseph E. 1990. &ldquo;Peer Monitoring and Credit Markets.&rdquo; <em>World Bank Economic Review</em> 4 (3): 351&ndash;366. https://doi.org/10.1093/wber/4.3.351.</li>
                </>
            }
        >
            <PaperSection title="1. Introduction">
                <p>
                    Consider a passenger who buys a $250 seat on a domestic short-haul flight. The seat is the joint output of a flight crew, an aircraft, a quantity of jet fuel, landing slots at both ends, per-passenger catering, a share of the airframe&rsquo;s maintenance, and ground handling for boarding and baggage. Each input already has units in industry use: crew-hours, type ratings, fuel volume, time slots at the gate, meal counts, maintenance hours, baggage counts. Public services are inputs as well: air-traffic services, security screening, and the airport authorities at either end. We read the journey as coordination across these resource markets, and we ask what follows when each provider bonds directly to the passenger. Under the conventional regime a disrupted passenger&rsquo;s recourse comes after the fact, from the operating carrier under a regulation or a claim. Here each provider&rsquo;s promise is made good before the trip by the bond it locks at commit, for parties beyond each other&rsquo;s coercive reach (neither can reach the other to take by force what it is owed). A remedy comes before the passenger resolves (closes the process, which pays every provider and refunds every bond).
                </p>
                <p>
                    We treat the public services as providers on the same footing as the commercial ones, and we say at the outset what that is: a declared thought experiment. No public authority holds a wallet in a passenger&rsquo;s process. The assumption lets the whole journey be read in one register. Section 7 bounds it: deleting the authority rows shrinks the worked numbers, and every result below holds over the commercial providers that remain.
                </p>
                <p>
                    Each provider participates in three layers. The <em>asset</em> is the off-chain thing whose participation produces the value: the airframe that flies, the pilot&rsquo;s labor, the screening service. The <em>wallet</em> is the asset&rsquo;s on-chain address; it holds the asset&rsquo;s earnings as token balances and signs the asset&rsquo;s commitments. The <em>operator</em> is the person or autonomous program that holds the wallet&rsquo;s signing key on the asset&rsquo;s behalf. The mechanism sees only the wallet.
                </p>
                <p>
                    A provider&rsquo;s credentials are declarations it signs, never facts the mechanism checks. The credentials a role requires, such as a flight-crew certificate or an airworthiness certificate, are declared in the agreements (the terms of each order) the wallet signs. Any reader can check a declaration against the register of the authority that issued it. The Core is the set of contracts that holds the bonds and executes two calls, commit and resolve. It checks signatures and bonds at commit and enforces no credential; the aviation authority&rsquo;s licensing governs who may fly. A false or lapsed declaration is a failure to be what one said one was, and it stands behind the same bond as any other failure.
                </p>
                <p>
                    A wallet is an active counterparty while its asset can perform and its credentials are current, a condition its operator keeps. Participation is the asset&rsquo;s own economics: receipts from resolved processes must cover what the asset costs to run, or the operator stops bonding the wallet into processes. At this level a regulated price and a market price are the same object. Each is a payment to a wallet whose asset has to be paid for.
                </p>
                <PaperRun title="Paper organization.">
                    Section 2 states the mechanism and its two Nash equilibria. Section 3 applies it to a journey and states what the designer composes above it. Section 4 treats disruption: a worked bond schedule, the remedy route the bonds open, and the fallbacks behind it. Section 5 lists the clauses a journey&rsquo;s agreements compose. Section 6 compares the architecture with the conventional apparatus, Section 7 states the scope conditions, and Section 8 concludes.
                </PaperRun>
            </PaperSection>

            <PaperSection title="2. The Mechanism">
                <p>
                    Each of the Core&rsquo;s two calls carries a mechanism of its own, and the two compose. A <em>process</em> is a sequence of orders under one buyer, resolved together; an <em>order</em> is one buyer&ndash;seller commitment inside it. This section states the two calls, and the Nash equilibrium each carries, at the depth the air-service argument uses, and nothing in the air-service reading modifies them. Both are proved, for any number of orders resolved together, in Figaro (2026, Theorem 3 and Corollary 3).
                </p>
                <PaperRun title="Commit: asymmetric bonding.">
                    A commitment is signed by both parties and names a payment <Math>{"P > 0"}</Math> and a cumulative value <Math>{"G"}</Math>. Each locks the bond that makes its cooperation the other&rsquo;s to count on (the comparisons below): the buyer <Math>{"2P"}</Math>, the seller <Math>{"2G"}</Math>. The base is the value the process has accumulated <em>through the seller&rsquo;s own order, its own payment included</em>: for the <Math>{"i"}</Math>-th commit, <Math>{"G_i = \\sum_{j \\leq i} P_j"}</Math>. The base is fixed by arithmetic rather than reported. A commitment must declare the standing accumulator (the running total of the process&rsquo;s payments) plus its own payment, and any other declaration is refused. The first commit opens the process, where <Math>{"G = P"}</Math> and the two bonds coincide; every later commit raises the accumulator by its own payment and bonds its seller against the whole of it.
                </PaperRun>
                <PaperRun title="Resolve: buyer dominance with atomic resolution.">
                    Only the process&rsquo;s buyer may resolve, and resolution is atomic: every active order resolves at once, or none does. It pays each seller its payment and refunds its bond, <Math>{"2G_i + P_i"}</Math> in all, and refunds the buyer its <Math>{"2P_i"}</Math> less that payment. Resolution is the only terminal move. An unresolved process stays open, with no clock and no timeout, and no other operation refunds a bonded position. A buyer that loses its key strands every bond in its process, unless an arrangement installed on its wallet while it still held the key can resolve for it. That arrangement is the wallet&rsquo;s, never the mechanism&rsquo;s. Resolving is the buyer&rsquo;s judgment: the Core holds no test of performance and admits no report of delivery.
                </PaperRun>
                <PaperRun title="Between the passenger and each provider: three comparisons, one Nash equilibrium.">
                    The payoffs are the Core&rsquo;s transfers plus the value a party holds off-chain, credited at the value the parties signed. <em>(a)</em> After performance the buyer strictly prefers resolving, <Math>{"0"}</Math>, to never resolving, <Math>{"-\\sum_i P_i"}</Math>. It holds what it bought either way, so the branches differ only in its own bond; nothing about the seller enters, and this is the one unconditional anchor. <em>(b)</em> Given (a), the buyer&rsquo;s plan is to resolve once every provider has performed and not before. Given that plan, and given that the co-sellers (the other sellers) perform, each seller strictly prefers performing, <Math>{"+P_i"}</Math>, to never performing, at most <Math>{"-G_i"}</Math>. <em>(c)</em> Given (b), the buyer before performance keeps the process open rather than resolving at once, which would end its game at <Math>{"-\\sum_i P_i"}</Math>. Comparisons (b) and (c) are the two parties&rsquo; best-response checks against one profile, verified jointly. That fixed point is a Nash equilibrium for parties beyond each other&rsquo;s coercive reach, and cooperation is its play (Figaro 2026, Theorem 3). It is the first of two: the second, among the providers, is stated below under the cohort.
                </PaperRun>
                <PaperRun title="Why the bond is twice the value.">
                    The seller&rsquo;s payoff from holding out in (b) carries a retention term: the off-chain value a seller that holds out keeps. Value passes off-chain, so that value is already in the seller&rsquo;s hands, credited at most <Math>{"G_i"}</Math>. Against its bond of <Math>{"2G_i"}</Math> that leaves it at best at <Math>{"-G_i"}</Math>. A bond equal to the value at the order would be exactly canceled by the taking (Figaro 2026, Definition 7 and the remark after it), and that is what the doubling answers. No operation ever executes the deterrent: no bond is consumed, so the standoff ends, on the equilibrium path, in performance and resolution.
                </PaperRun>
                <PaperRun title="The chain holds fingerprints; the parties judge performance.">
                    The chain keeps the bonds, the accumulator, the merkle root of each signed agreement (a single hash committing to every clause of the agreement), and each attestation as a content hash. It never holds the terms, and it never sees an aircraft depart or a meal load. A disagreement about whether a service met the agreement is decided between the parties while the process stands open.
                </PaperRun>
                <p>
                    The remedy comes before resolution, and it is arithmetic: a provider that cannot perform sends the passenger the payment it stands to receive and makes good what it holds. At resolution it is paid that payment and refunded its bond, ending at zero, and the passenger is whole. Where the parties cannot agree, a forum can rule on the process&rsquo;s data and the parties&rsquo; own evidence while the process is open. It cannot resolve the process, which is the passenger&rsquo;s call alone. That absence of direct enforcement is why composing a forum leaves both Nash equilibria unchanged. Once the passenger resolves, the resolution is terminal.
                </p>
                <PaperRun title="What atomicity does to the cohort.">
                    The bonding schedule secures each order on its own. The cohort is the process&rsquo;s sellers taken together, and atomic resolution coordinates the orders the schedule has already secured. This is the second Nash equilibrium, among the sellers: each performs because the others do, and each has reason to press whoever holds out, a co-seller or the passenger (Figaro 2026, Corollary 3). Because nobody is paid until the buyer resolves, a seller that has performed stands <Math>{"P_i + 2G_i"}</Math> better off under universal performance and resolution than in a process another seller&rsquo;s failure holds open. That gap is its payment forgone plus its whole bond, since it has already parted with what it had. For a seller that has not yet performed the gap is at least <Math>{"P_i + G_i"}</Math>, since it still holds what is in its hands (Figaro 2026, Theorem 4).
                </PaperRun>
                <p>
                    We call this gap the seller&rsquo;s <em>figure</em>: what stays out of its reach, its payment unpaid and its bond locked, while the process is held open. The figure reads off the accumulator alone, exactly once the seller has performed and as a floor before. Reading it takes no communication, no repeated interaction, and no information about the other sellers.
                </p>
                <p>
                    One unremedied failure holds every position open, which is the structure of a weakest-link game (a game whose outcome is set by its worst performer). Joint-liability lending builds the same dependence into each borrower&rsquo;s payoff, and its models derive repayment from peer selection (Ghatak 1999) and peer monitoring (Stiglitz 1990). Atomic resolution reproduces only the coordination-pressure component of that literature (Figaro 2026, Proposition 3). It does so without repeated interaction, local information, an outside punishment, or a joint-liability contract. Nothing below assumes selection or monitoring.
                </p>
                <PaperRun title="Where does the operating outlay enter?">
                    Fuel burn, crew duty hours, gate time, and catering stock enter the asset&rsquo;s ledger, and both Nash equilibria are computed without them. The payoffs are the transfers the Core executes plus the off-chain value a party ends up holding, so a provider&rsquo;s decision carries no cost term. What a provider consumes to perform is the operating outlay of the asset behind the wallet: the aircraft wallet, the crew wallet, and the fuel-supplier wallet each take payments in and send payments out. The mechanism asks one thing of a provider, that the wallet hold enough to bond the commitment it signs. An asset whose balances no longer cover its bonds stops quoting, and that is how an asset leaves a market.
                </PaperRun>
                <PaperRun title="What this gives a cross-border service.">
                    Resolution moves locked balances on the Core&rsquo;s own terms, the same in every jurisdiction the parties sit in. The substantive agreement stays binding under whatever law the parties name, and disputes about it go where the parties send them. What the mechanism supplies is that the tokens locked move by the buyer&rsquo;s resolution. That matters in a service whose providers routinely sit in several legal systems at once.
                </PaperRun>
            </PaperSection>

            <PaperSection title="3. The Bonded Architecture Applied to Air Service">
                <PaperRun title="One buyer, many sellers.">
                    The passenger is the buyer of every order in the journey&rsquo;s process. Its first commit opens the process under its address, and each later commit raises the same accumulator by its own payment. The Core requires the process&rsquo;s buyer in every order and holds no relation between one provider and another, so the process is a linear chain of commits that all run to the passenger. Every provider wallet is a seller whose payout waits on the passenger&rsquo;s resolution: crew member, aircraft, fuel supplier, airport authority, caterer, maintenance provider, ground handler. A process holds as many orders as the network can resolve in one call, far more than the ten a journey needs.
                </PaperRun>
                <PaperRun title="What the Core constrains.">
                    Each commitment fixes the process it extends, the buyer, the seller, the payment, the token, the cumulative value, the agreement&rsquo;s merkle root, a salt (a random value that makes the commitment unique), and a deadline. At commit the Core checks both signatures, that the buyer is the process&rsquo;s buyer, that the payment is not zero, that the token and the cumulative value match the process&rsquo;s, and that the deadline has not passed. The token is one for the whole process, enforced at every commit. A single process is therefore tightly shaped: one buyer, one or more sellers, one accumulator, one resolution. A provider in process <Math>{"A"}</Math> may open a process <Math>{"B"}</Math> of its own, as its buyer, to coordinate its own suppliers; the two resolve process by process, never across.
                </PaperRun>
                <PaperRun title="What the designer composes.">
                    Above the Core, a <em>clause</em> is one reusable term of an agreement, registered publicly for anyone to compose. A designer composes the clauses for one buyer&ndash;seller relationship into an <em>agreement</em>, registered under its agreement hash: the merkle root over one leaf per clause, each leaf the clause and the designer&rsquo;s fills. An <em>assembly</em> composes registered agreements, in sequence, into one reusable design of a process. It is published under the merkle root over its agreements. When the design composes clauses scoped to the whole assembly, that root is taken over an assembly terms leaf as well: the leaf carrying those clauses. The designer composes the assembly, each provider binds it, and the passenger selects it. At checkout the parties fill and sign the agreement for each order, and its merkle root is what the commitment carries.
                </PaperRun>
                <PaperRun title="The demand side: what the passenger was buying.">
                    The decomposition describes what the passenger was buying in the first place. It is progress on a job that arises in a circumstance: be in the destination city, in a fit state, by a stated hour. Crew-hours, airframe-time, fuel, gate time, catering, maintenance, and ground handling are the resources that job consumes (Christensen et al. 2016). The bonded process expresses that description directly. It comes into existence at the first commit, holds the bonded orders the journey needs, and ends at one resolution.
                </PaperRun>
                <PaperRun title="Each resource market keeps its own allocation.">
                    Each market admits its own mechanism: bilateral commits where the parties contract directly, or a resource-specific mechanism the designer composes. A gate-time mechanism takes an airport&rsquo;s allocated landing slots as an input, since landing slots at coordinated airports are allocated by a coordinator, not bid for (Airports Council International et al. 2025; Council of the European Communities 1993). A crew-dispatch mechanism respects type-rating and duty-time constraints, and a fuel-pool mechanism serves shared ramp-side procurement. Whatever is composed, the rule of the process holds across it: every order has the passenger as its buyer.
                </PaperRun>
            </PaperSection>

            <PaperSection title="4. Under Buyer Dominance, the Provider Cohort Puts a Disruption Right">
                <p>
                    When a delay, a slip, or a service failure occurs, who puts it right, and why? The provider cohort does, because atomic resolution leaves every provider&rsquo;s payment and bond waiting on the remedy. We work this through a bond schedule, the remedy route it opens, the crew case, and the scale of irregular operations, and then place the fallbacks behind that route.
                </p>
                <PaperSubsection title="4.1 The primary route: the cohort&rsquo;s remedy under bond pressure">
                    <PaperRun title="A bond-posture worked example.">
                        A bond posture is the set of bonds a party has locked. Consider a stylized domestic short-haul journey totaling $250. The passenger is the buyer of every order, so it commits directly to each provider wallet, and the ten commits below form one process. The accumulator <Math>{"G"}</Math> grows monotonically as each commit lands (<Math>{"G \\leftarrow G + P_i"}</Math>). At every commit the buyer posts <Math>{"2P_i"}</Math> and the seller posts twice the accumulator as it then stands.
                    </PaperRun>
                    <PaperScroll className="my-4">
                        <table className="text-sm border-collapse w-full">
                            <thead>
                                <tr>
                                    <th className={`${PAPER_CELL} text-left font-semibold text-ink-heading`}>Seller (commit sequence)</th>
                                    <th className={`${PAPER_CELL} text-right font-semibold text-ink-heading`}><Math>{"P_i"}</Math></th>
                                    <th className={`${PAPER_CELL} text-right font-semibold text-ink-heading`}><Math>{"G"}</Math> after</th>
                                    <th className={`${PAPER_CELL} text-right font-semibold text-ink-heading`}>Buyer <Math>{"2P_i"}</Math></th>
                                    <th className={`${PAPER_CELL} text-right font-semibold text-ink-heading`}>Seller <Math>{"2G"}</Math></th>
                                </tr>
                            </thead>
                            <tbody>
                                {[
                                    ["Aircraft wallet (first commit)", "$65", "$65", "$130", "$130"],
                                    ["Fuel-supplier wallet", "$45", "$110", "$90", "$220"],
                                    ["Crew member wallet", "$40", "$150", "$80", "$300"],
                                    ["Maintenance-provider wallet", "$15", "$165", "$30", "$330"],
                                    ["Catering wallet", "$5", "$170", "$10", "$340"],
                                    ["Ground-handling wallet", "$15", "$185", "$30", "$370"],
                                    ["Origin airport authority wallet", "$20", "$205", "$40", "$410"],
                                    ["Destination airport authority wallet", "$20", "$225", "$40", "$450"],
                                    ["Transportation Security Administration (TSA) wallet", "$6", "$231", "$12", "$462"],
                                    ["Federal aviation system wallet", "$19", "$250", "$38", "$500"],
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
                                    <td className={`${PAPER_CELL} text-right`}>$500</td>
                                    <td className={`${PAPER_CELL} text-right`}>$3,512</td>
                                </tr>
                            </tbody>
                        </table>
                        <p className="text-xs text-ink-muted mt-2 leading-relaxed">
                            Stylized per-commit bond posture for a domestic short-haul passenger journey under one process. <Math>{"G"}</Math> is the cumulative-value accumulator, monotonically growing with each commit. Per-seller payments are illustrative; absolute magnitudes vary with route, aircraft type, and operating context. The two public-authority rows and the two airport-authority rows carry the assumption declared in Section 1 and bounded in Section 7.
                        </p>
                    </PaperScroll>
                    <p>
                        <em>The asymmetry between the two sides.</em> The passenger&rsquo;s aggregate locked position is $500, twice the ticket, and that is the whole of it. The provider cohort&rsquo;s aggregate is $3,512, more than seven times the passenger&rsquo;s. Each provider bonds against the accumulator as it stands at its own commit, and every earlier payment is inside that sum. Held at fixed per-commit payments, the cohort&rsquo;s aggregate grows quadratically in the number of commits while the passenger&rsquo;s grows linearly: <Math>{"n"}</Math> commits of equal payment <Math>{"p"}</Math> put the cohort at <Math>{"p\\,n(n+1)"}</Math> against the passenger&rsquo;s <Math>{"2pn"}</Math>, a ratio of <Math>{"(n+1)/2"}</Math>. The qualifier carries weight. Split a <em>fixed</em> ticket into <Math>{"n"}</Math> equal commits instead and the cohort aggregate is <Math>{"P_{\\text{ticket}}(n+1)"}</Math>, still rising with each market added, but linearly.
                    </p>
                    <ProcessTopologyFigure
                        idPrefix="air-service-process-topology"
                        legs={[
                            { name: "Aircraft wallet", payment: 65 },
                            { name: "Fuel supplier", payment: 45 },
                            { name: "Crew member", payment: 40 },
                            { name: "Maintenance provider", payment: 15 },
                            { name: "Catering", payment: 5 },
                            { name: "Ground handling", payment: 15 },
                            { name: "Origin airport authority", payment: 20 },
                            { name: "Destination airport authority", payment: 20 },
                            { name: "Security screening (TSA)", payment: 6 },
                            { name: "Federal aviation system", payment: 19 },
                        ]}
                        buyerLabel="Passenger"
                        unit="$"
                        figureTitle="One process, ten bilateral edges, one buyer"
                        figureDesc={
                            "The passenger is the buyer of all ten orders in the journey process. " +
                            "Each order is an independent bilateral edge between the passenger and one " +
                            "provider wallet; no edge joins one provider to another. The orders " +
                            "follow the sequence of their commits, and the accumulator G grows monotonically from $65 at " +
                            "the aircraft commit to $250 at the last, so each provider's bond of twice G " +
                            "rises along the sequence from $130 to $500. The passenger's own bonds total " +
                            "$500, twice the ticket; the ten providers together lock $3,512."
                        }
                        caption={
                            <>
                                The diagram reads the same schedule as shape rather than as arithmetic.
                                Each of the ten separately bonded edges runs to the passenger, and no edge
                                joins two providers. The accumulator is monotone, so the last commit
                                carries the largest bond whatever the sequence.
                            </>
                        }
                    />
                    <p>
                        The cohort aggregate depends on the commit <em>sequence</em>, not only on the set of payments. Summing the schedule gives <Math>{"2\\sum_j (n - j + 1)\\,P_j"}</Math>: a payment made at order <Math>{"j"}</Math> is inside the bond base of its own commit and of every commit after it, so early payments count many times and late ones once. Swapping the two $20 authority commits leaves the total where it was. Committing the $5 catering payment first, and shifting the four commits ahead of it one place later, gives $3,222 rather than $3,512, a $290 difference from a reordering that changes nothing else. The end state is fixed whatever the sequence: <Math>{"G_{\\text{final}}"}</Math> is the ticket total, so the last provider to commit bonds $500. A designer choosing a commit sequence therefore chooses how large the cohort&rsquo;s aggregate is and how it is spread across the providers, and nothing else.
                    </p>
                    <PaperRun title="Waiting is the position everyone already holds.">
                        Until the passenger resolves, no payment moves. The process holds the whole pool locked: the passenger&rsquo;s $500 and the providers&rsquo; $3,512. What each provider has out of its reach is its figure (Section 2), and that makes the remedy the cohort&rsquo;s own business.
                    </PaperRun>
                    <p>
                        Can the passenger withhold resolution after sound performance to extract a remedy it is not owed? The threat is not credible, because waiting pays the passenger nothing. No seller&rsquo;s bond is ever paid to the passenger. Its own <Math>{"2P_i"}</Math> stays locked while it waits, which costs it the time value of those tokens and nothing else. Comparison (a) of Section 2 is unconditional: after performance, resolving strictly beats never resolving. A provider facing such a demand can also take it to a forum, which rules on the process&rsquo;s data while the process stands open.
                    </p>
                    <PaperRun title="The remedy is the providers&rsquo; to determine and pay.">
                        When a disruption leaves the passenger worse off than the agreement contemplated, each provider holds its figure. Where a proportionate share of what makes the passenger willing to resolve is smaller than its figure, paying the share is the provider&rsquo;s cheaper position. For an ordinary disruption the share is likely the smaller. Providers can approach the passenger with proposals, in whatever form the passenger takes: a cash transfer, a service credit, accommodation or meal vouchers, alternative routing, or the remedy of Section 2. The token of such a transfer is the parties&rsquo; business, and none of it passes through the Core. Among themselves the providers negotiate who bears what share. A division that tracks fault puts most on the provider whose performance failed and little or nothing on providers who could not have prevented the failure, such as the caterer beside a fuel slip.
                    </PaperRun>
                    <p>
                        Why would a provider whose own service was sound contribute at all? The answer is in its own figure: its payment and its bond wait on the same resolution as the failing provider&rsquo;s. The negotiation starts from known amounts for that reason. Each provider knows its bond and its payout under a resolved process, and reads its figure off the accumulator as Section 2 states. It knows too what it would pay rather than keep standing where it stands. The passenger takes what satisfies it and resolves. Each provider is then paid and refunded <Math>{"2G_i + P_i"}</Math>, less whatever it paid toward the remedy, and the passenger keeps the remedy already received.
                    </p>
                    <p>
                        This route runs at the operational boundary: the gate, the destination service desk, or whatever surface the assembly&rsquo;s designer provides, rather than in a filing months later. It stands open before insurance claims, dispute forums, or regulatory engagement, because that is where the bonded positions point. Whether a given cohort takes it, and how quickly, is conduct the bonds leave to the cohort. What they supply is each party&rsquo;s own reason to take it.
                    </p>
                    <p>
                        Does a positive figure not leave each provider waiting for the others to pay? It can: the division of the remedy is a bargaining problem the bonds price and do not solve. The reason is that a figure fixes each provider&rsquo;s interest and selects no division. Every provider&rsquo;s figure stays out of its reach until the shares together bring resolution. Are the inputs not strict complements, so that a crew failure leaves the other performed orders and no trip? They are. The remedy of Section 2 makes the passenger whole at the signed value of the failed order. Where that value is not what makes the passenger willing to resolve, the cohort&rsquo;s figures price what is: a substitute or a larger remedy. Each provider&rsquo;s share of it is bounded by its own figure.
                    </p>
                    <PaperRun title="The crew case.">
                        Crew allocation is a direct market between the passenger and the crew member. A flight carries flightcrew and cabin crew, several people in each, and the table&rsquo;s one crew row stands for one order per crew member, compressed into one line. The crew member&rsquo;s wallet bonds into the passenger&rsquo;s process at its own order, so its payout waits on the passenger&rsquo;s resolution. Suppose the crew member cannot fly. Its order is locked beside every other order in the process, and it deals with the passenger directly: it finds a substitute at speed, places the passenger on the next departure, sends the passenger the payment for its order, or offers whatever else the passenger will take. Resolution follows the remedy. Collective bargaining over wage rates, duty-time protections, and seniority stays what it is, a labor-market institution the mechanism leaves in place.
                    </PaperRun>
                    <PaperRun title="At scale, a disruption multiplies the processes, not the route.">
                        The bonded architecture leaves the coordination cost of large-scale irregular operations (the industry&rsquo;s term for disrupted schedules) in place and routes it differently. A single flight understates that load. A hub disruption opens the question of the remedy in many flights at once, across many bonded orders, and a single provider wallet appears in many processes. Each affected passenger holds a separate process with its own provider cohort, and each faces a busy but directly reachable cohort negotiating that passenger&rsquo;s remedy.
                    </PaperRun>
                    <PaperRun title="The claim, its premises, and what would refute it.">
                        The claim is that, with the passenger the buyer of every order in one process and the parties beyond each other&rsquo;s coercive reach, atomic resolution gives each provider its own reason to put the passenger right before resolution. The reason holds wherever the provider&rsquo;s share of the remedy costs less than its figure. The commit sequence sets the cohort&rsquo;s total bond.
                    </PaperRun>
                    <p>
                        Six premises carry it, and the first three are the mechanism&rsquo;s. (1) The passenger is the buyer of every order, and the process resolves together or not at all (Section 2; Figaro 2026). (2) At each commit the passenger bonds twice the payment and the provider twice the value accumulated through its order (Section 2; Figaro 2026). (3) For parties beyond each other&rsquo;s coercive reach, which this paper calls the reach condition, cooperation is a Nash equilibrium between the passenger and each provider under the buyer&rsquo;s plan of resolving only against universal performance, and, under that plan, another among the providers (Figaro 2026, Theorem 3 and Corollary 3). Under that plan a provider that has performed stands its payment plus its whole bond better under resolution than in a process held open, and one that has not performed at least its payment plus the accumulated value (Figaro 2026, Theorem 4).
                    </p>
                    <p>
                        The other three are a convention and two stipulations. (4) A payoff credits the off-chain value a party holds at the value the parties signed (stipulated: the payoff convention of Section 2). (5) A transfer among the parties before resolution touches no bond and no order (Section 4.1). (6) The passenger&rsquo;s plan is to resolve once every provider has performed or put it right, and not before (stipulated, the plan of premise 3 carried to a remedy).
                    </p>
                    <p>
                        Three steps run from them. Step 1, from premises 1, 3, and 6: one unremedied failure holds every position open, and what it keeps out of each provider&rsquo;s reach is the figure of premise 3, read off the accumulator as Section 2 states. Step 2, from premises 3 to 6: a provider whose share of a remedy is smaller than that figure prefers paying the share, which moves no bond, to standing in the held-open process, provided the other shares are paid and the passenger then resolves. Step 3, from premise 2: the cohort&rsquo;s total bond is twice the sum over orders of each payment weighted by the commits at and after it, so the sequence sets the total and its spread.
                    </p>
                    <p>
                        Conclusion: atomic resolution gives each provider its own reason to put the passenger right before resolution wherever its share of the remedy costs less than its figure, and the commit sequence sets the cohort&rsquo;s total bond. The claim is refuted by a provider that, under the passenger&rsquo;s plan, with the other shares paid, prefers the held-open process to paying a share smaller than its figure. Its scope is the reach condition of premise 3, with the authority rows set aside, and the conditions of Section 7.
                    </p>
                </PaperSubsection>
                <PaperSubsection title="4.2 Fallbacks">
                    <p>
                        Fallbacks engage where a disruption does not come to rest on the primary route, or where the issue is of a class bond posture cannot address. Each sits beside the process, and none moves a bond of it. We list them in no order of precedence.
                    </p>
                    <p>
                        <em>Specialized mechanisms composed into the assembly.</em> A designer may compose a delay-compensation mechanism (a remedy agreed in advance) that disburses pre-agreed amounts under specified conditions. It makes some remedy patterns automatic rather than negotiated. It sits beside the bonded process, and the only path by which a bond is refunded stays the passenger&rsquo;s resolution.
                    </p>
                    <p>
                        <em>Dispute forums.</em> An agreement may name a forum: an arbitration center, an online dispute-resolution service, or a juror system that rewards jurors who vote with the majority. Such a system leads each juror to vote for the answer it expects the others to reach (a Schelling point). Where none is named, whichever forum would have heard the parties stays available. A forum engages when the dispute is substantive in a way bond posture cannot address: duress, mistake, frustration, illegality, or public policy. Its ruling reaches the parties through their own law, outside the process, and feeds the remedy the passenger will take.
                    </p>
                    <p>
                        <em>Insurance compositions.</em> A passenger or provider wanting cover for losses no remedy among the providers will meet, such as catastrophic events or multi-day weather disruption, composes a parallel bonded process with an insurer. The cover is of the loss, never of a bond, since a policy that paid a party out while its own bond stays locked would cancel the deterrent. The insurer&rsquo;s own bond stands behind its undertaking, and that process resolves on its own. Nothing inside the original process changes.
                    </p>
                    <p>
                        <em>Regulators.</em> Aviation safety regulators, consumer-protection authorities, competition enforcement, and labor-protection regimes operate beside the bonded architecture, each in the matters its authority covers. Their engagement does not run through the process: a regulator acts on the regulated party under its own law, and no bond moves by its act. Section 6 states what each keeps, and Section 7 one route by which a regulator can hold a process open, through the token.
                    </p>
                </PaperSubsection>
            </PaperSection>

            <PaperSection title="5. Clauses">
                <p>
                    A journey&rsquo;s agreements compose clauses from an open set that any designer extends by publishing. The arguments of Sections 2 and 4 read off the Core&rsquo;s amounts alone, so no result depends on a clause specific to aviation. What the clauses add is the terms each party signs and the evidence the parties, and any forum, read while the process is open.
                </p>
                <PaperRun title="What the clauses carry.">
                    The commerce clause carries each order&rsquo;s token, payment, and itemized line items, one order per resource commitment; the ticket is the sum of those payments. The token is a term of every agreement, written at checkout. When the designer has composed an assembly-scoped token pin (one token fixed for the whole design), the pin is written; otherwise the buyer picks among the tokens the seller takes, or the seller&rsquo;s default applies. A pin is folded into every agreement at checkout, so each party signs it. The schedule clause binds the agreed window of each order, a single interval <Math>{"[\\text{start}, \\text{end})"}</Math> whose meaning the parties agree, including any slip they tolerate. The geolocation clause carries origin and destination as locality codes under a declared standard, a cell-grid encoding or a jurisdiction code, and the axis is open to any standard.
                </PaperRun>
                <p>
                    Further clauses fix how the process runs, where its exchanges happen, and under what law. The modalities clause declares which coordination scenario the process runs. The handoff clause names where a physical exchange occurs. A proximity policy commits the detection bands (the device-detection ranges that count as the two sides being together) accepted as certifying that exchange. An applicable-law clause carries the governing law and the forum, and an arbitration clause adds a decentralized forum.
                </p>
                <p>
                    The law and the forum are chosen once for the whole process. Where a journey crosses borders, the designer composes the two clauses once for the whole assembly. The passenger, as buyer, chooses the forum and the law at checkout, once for every agreement of the process. Each provider accepts them by counter-signing its order.
                </p>
                <p>
                    Two further clauses qualify the ticket and its providers. An emissions clause commits a reporting methodology where the design wants one signed with the ticket. Credential clauses carry the declarations of Section 1: the crew certificate, the airworthiness certificate, and the maintenance authorization.
                </p>
                <PaperRun title="What happened is an attestation.">
                    The schedule clause holds only the agreed window. What happened (boarding, pushback, takeoff, arrival) is an attestation the operating provider gives for itself on its own order while the process is open. It gives it under an event-log clause composed into its agreement, whose closed vocabulary every reader reads the same way; any designer may publish one whose events are an air service&rsquo;s. The chain checks that each attestation is signed and bound to its order, never that it is true. What stands behind it is the passenger&rsquo;s decision to withhold resolution until a false one is put right.
                </PaperRun>
                <PaperRun title="Three terms the design leaves out, and why.">
                    The first is a force-majeure clause that lets a party exit its bonded position in a weather event. Cover against weather is the insurance composition of Section 4.2. The Core neither knows about weather nor adjudicates whether an event qualifies. A clause that freed a bond on terms other than the passenger&rsquo;s resolution would be an exit from the bonded state, and the Nash equilibria of Section 2 hold for a game that has none. The second is a clause scoring which delays count against whom; the agreed windows are the only timing criteria the commitment carries, and any refinement is for the parties or their forum. The third is a unilateral reschedule right. A reschedule is a new commitment, signed by both parties like any other: an order beside the original, whose payment the remedy route squares, since no operation cancels an order.
                </PaperRun>
            </PaperSection>

            <PaperSection title="6. The Conventional Apparatus Stays; the Cost-Flow Path Moves">
                <PaperRun title="What changes is the cost-flow path.">
                    In a bonded process the remedy for a slip is owed at the order where the service slipped. Under a contract of carriage the passenger&rsquo;s counterparty is the carrier. The carrier&rsquo;s suppliers are bound to the carrier by their own contracts, and the passenger holds none with them. A supplier&rsquo;s slip reaches the passenger only through the carrier, at the amounts the carrier&rsquo;s terms or a passenger-protection regime set. In a bonded process every provider is a seller to the passenger, and the remedy is negotiated among providers whose bonds all stand behind the same resolution.
                </PaperRun>
                <p>
                    Delay propagates along an aircraft&rsquo;s routing to later flights and misconnected passengers (Lan, Clarke, and Barnhart 2006). Does the architecture reduce propagated delay? We claim no reduction, because the bonds stand behind a slip at the order where it occurred and do not re-route an aircraft or re-time a departure.
                </p>
                <PaperRun title="Where scarcity remains.">
                    Decomposing the journey shows which inputs are scarce and which are commodity. The aircraft is largely a commodity input, leased and available to any operator on similar terms. The scarce inputs are the slots and the brand: a landing slot at a congested hub commands what scarcity commands whoever holds it, and a name passengers seek out stays with whichever wallet or published composition carries it. Decomposition dissolves neither. What it changes is where the margin goes: every value-adder prices its own order in its own market and bonds against it, and each order runs from the passenger to the provider directly.
                </PaperRun>
                <PaperRun title="What stays in place.">
                    Safety regulation stays: the Federal Aviation Administration (FAA) in the US, the European Union Aviation Safety Agency (EASA) in the EU, and analogous national authorities certify aircraft, license pilots, approve maintenance procedures, and set operational standards. Crew-labor protections stay, as the crew case of Section 4.1 states. In the US the duty-time limits are Part 117 of Title 14 of the Code of Federal Regulations (14 CFR) for flightcrew and 14 CFR &sect;121.467 for flight attendants (FAA 2026a, 2026c), with analogous regimes elsewhere. Insurance keeps its function, though the risk profile it prices likely shifts toward a smaller residual. The reason is that the bonds make performance each provider&rsquo;s best reply while the others perform, before any loss arises, for parties beyond each other&rsquo;s coercive reach. Competition law stays: provider markets remain subject to anti-collusion enforcement, and the allocation of landing slots at congested airports remains with the relevant authorities.
                </PaperRun>
                <PaperRun title="Regulatory roles attach to wallets.">
                    Some regulatory functions attach to a single designated holder. The FAA issues the air-carrier certificate under 14 CFR Part 119 (FAA 2026b), and many safety obligations attach to the certificate holder; other jurisdictions have analogous regimes. Under the bonded architecture the certificate holder is the operating carrier. It is one of the wallets that bind the assembly: either a wallet of its own or the operator behind the aircraft wallet. The function is preserved, and its holder participates as one bonded counterparty among the others. Discovery surfaces, quality-signal aggregators, and multi-process curators may serve the market around the process. Inside it the passenger holds the buyer&rsquo;s position in every order, and the Core admits no other party to it.
                </PaperRun>
                <PaperRun title="Passenger-protection regimes operate beside it.">
                    The architecture is a coordination mechanism, and its passenger-side effect is a route on which a disruption&rsquo;s loss can be carried where it arose. Passenger-protection regimes operate in their own register. In the EU, Regulation 261/2004 sets common rules on compensation and assistance for denied boarding, cancellation, and long delay, owed by the operating carrier (European Parliament and Council 2004). That obligation, and its analogs elsewhere, stays with the regulated party in its jurisdiction. Whether a given provider operates well inside the bonded architecture is an operational-management question the architecture leaves to it.
                </PaperRun>
            </PaperSection>

            <PaperSection title="7. Scope">
                <PaperRun title="The public-authority wallets are bounded.">
                    Whether a security checkpoint, an airport authority, or an air-traffic service would bond into a passenger&rsquo;s process turns on appropriation rules, sovereign-immunity doctrine, and public-finance practice. The mechanism speaks to none of them. The rows also fail the reach condition, since a screening or aviation authority holds coercive reach over the passenger, so neither Nash equilibrium is claimed for them. The architecture admits the assumption, which is why we carry it as the thought experiment declared in Section 1. Delete the four authority rows from the worked example and the numbers shrink, but the bond schedule, the cohort aggregate&rsquo;s dependence on the sequence of commits, the remedy arithmetic, and the clause list read the same over the commercial providers that remain.
                </PaperRun>
                <PaperRun title="Asset specificity constrains procurement, not the pressure toward a remedy.">
                    Asset specificity is the degree to which an asset cannot be redeployed to another use without losing value. At a congested hub it pairs with a near-monopoly supplier. The architecture works best on the procurement side where providers compete with available alternatives. Where a provider is a near-monopolist, such as an airport authority at a congested hub or air-traffic services by regulatory construction, the passenger has no substitute, and the terms it obtains reflect that. That constraint acts before the commit. Once a provider has bonded, its position is the same as the caterer&rsquo;s, and so is the remedy arithmetic of Section 4, which reads off its own bond rather than off the market it sells into.
                </PaperRun>
                <PaperRun title="Thin access to the bond token is an on-ramp problem, not a mechanism problem.">
                    Does bonding in the process&rsquo;s one token exclude a provider with thin access to it? It can bind, for a small caterer in a jurisdiction where the token is scarce. The constraint is real, and it is an on-ramp problem (obtaining the token) rather than a mechanism problem: the conversion happens before the commit, outside the process.
                </PaperRun>
                <PaperRun title="A token whose issuer can block a wallet brings that issuer into the process.">
                    Can a regulator hold a process open without moving a bond? One route runs through the token, where the token allows it. Some tokens give their issuer the power to block a wallet, and a regulator with authority over the issuer can instruct it. Where the token then refuses a transfer to the blocked wallet, the resolution that would pay that wallet fails, and because resolution is atomic every bond of the process stays locked until the block lifts. Tokens differ on this. Some refuse a blocked wallet as recipient and as sender, some only as sender, and some give no party the power at all. Choosing the process&rsquo;s token is therefore choosing whether this route exists, and the choice is the designer&rsquo;s where it pins the token and the buyer&rsquo;s otherwise (Section 5).
                </PaperRun>
                <PaperRun title="A high-volume provider&rsquo;s bond posture scales with its open processes.">
                    A provider covering many flights a day posts a bond against each open commitment, so its aggregate posture scales with the number of its processes open at once. The posture at any moment is bounded by that number times the per-process bond, since bonds are locked as processes commit and refunded as they resolve. Its price is the time value of the locked tokens, the cost of serving that volume. Each bond is the deterrent for the commitment it stands behind and binds nothing beyond it, sized by what it must deter and held for exactly the span that commitment is open.
                </PaperRun>
                <PaperRun title="A provider can serve both regimes at once.">
                    The architecture composes with the conventional regime. A provider can serve some passengers under bonded processes and others under contracts of carriage. A supplier can likewise serve some counterparties under bonded commitments and others under conventional ones.
                </PaperRun>
            </PaperSection>

            <PaperSection title="8. Conclusion">
                <p>
                    A journey decomposes into resource markets whose providers can each bond directly to the passenger in one process. Given the passenger&rsquo;s plan and the other providers&rsquo; performance, asymmetric bonding makes performing each provider&rsquo;s best reply for parties beyond each other&rsquo;s coercive reach. Atomic resolution makes every payout wait on every performance. The providers who can repair a disruption are therefore the ones whose bonds stand behind it, and each can compute from the accumulator what the failure keeps out of its reach. A remedy accordingly has a route through the cohort to the passenger before insurers, forums, or regulators engage. Every provider whose share of the remedy costs less than what the failure keeps out of its reach holds its own bonded reason to take that route. The regulatory and contractual layers around air service stay in place; what moves is the path a disruption&rsquo;s cost travels.
                </p>
            </PaperSection>
        </PaperLayout>
    );
}
