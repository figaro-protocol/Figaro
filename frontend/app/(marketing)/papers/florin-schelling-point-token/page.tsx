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

export const metadata: Metadata = withOg({
    title: "The Florin: A Schelling-Point Token Issued at Zero — Figaro",
    description:
        "A token issued at zero after the work is done, controlled by no central operator, disclosed in full before anyone holds it, and worth something only if strangers use it. Read against its facts, each of the securities tests' questions fails for a florin as it is first minted; the disclosure those tests exist to compel is the substrate itself. By the protocol's rules such a token is a Schelling point, and it is a utility token wherever a designer gates a process with it.",
});

export default function FlorinSchellingPointTokenPaper() {
    return (
        <PaperLayout slug="florin-schelling-point-token"
            title="The Florin: A Schelling-Point Token Issued at Zero"
            subtitle="From Howey to Sufficiently Decentralized to a Focal Point"
            author="Figaro"
            date="April 2026"
            watermark="Figaro Protocol · Preprint"
            abstract={
                <>
                    <p>
                        A token sold before its network exists is held by investors, and its project takes the shape of a company that the securities tests were written for. The florin&rsquo;s genesis allocation is minted at zero to three wallets, the founder&rsquo;s, the supporters&rsquo;, and the DAO&rsquo;s, in no public offer. The designers&rsquo; reserve is minted afterward, only on the counted use of published work. No rule of the protocol, the rules every trade and every holder meets, is conditioned on the florin. We read the four questions of <em>Howey</em> against the florin&rsquo;s facts: for a florin as it is first minted each fails, and a secondary purchase reopens only the first. The European regulation&rsquo;s offer obligation does not attach to an allocation made for free, nor, arguably, to a reserve with no identifiable issuer. The disclosure those tests exist to compel is the substrate itself: public rules nobody can change, and public data that is the act of trading. The condition under which one official judged a network sufficiently decentralized holds on its first day. In Singapore, Japan, Korea, and China the rule attaches to the providers through which tokens trade or to an issuer who takes value from the public, which the florin lacks. By the protocol&rsquo;s rules the florin is a Schelling point (Schelling 1960): recognition is the one reason they leave to hold it. Where a process design fixes the florin as its token, the parties to its processes sign to price and bond them in florins, and the florin is a utility token for those processes.
                    </p>
                </>
            }
            references={
                <>
                    <li>Bacharach, Michael. 2006. <em>Beyond Individual Choice: Teams and Frames in Game Theory</em>. Edited by Natalie Gold and Robert Sugden. Princeton, NJ: Princeton University Press.</li>
                    <li>Buterin, Vitalik. 2014. &ldquo;Ethereum: A Next-Generation Smart Contract and Decentralized Application Platform.&rdquo; White paper. Accessed October 18, 2026. https://ethereum.org/whitepaper/.</li>
                    <li>Buterin, Vitalik. 2020. &ldquo;Credible Neutrality as a Guiding Principle.&rdquo; <em>Nakamoto</em>, January 3, 2020. Archived January 6, 2020, at http://archive.md/20200106090252/https://nakamoto.com/credible-neutrality/. Republished at <em>balajis.com</em>. Accessed October 19, 2026. https://balajis.com/p/credible-neutrality.</li>
                    <li>CFTC (US Commodity Futures Trading Commission). 2015. <em>In the Matter of Coinflip, Inc., d/b/a Derivabit, and Francisco Riordan</em>. CFTC Docket No. 15-29. Order, September 17, 2015.</li>
                    <li>European Parliament and Council. 2023. <em>Regulation (EU) 2023/1114 of the European Parliament and of the Council of 31 May 2023 on markets in crypto-assets, and amending Regulations (EU) No 1093/2010 and (EU) No 1095/2010 and Directives 2013/36/EU and (EU) 2019/1937</em>. <em>Official Journal of the European Union</em> L 150 (June 9, 2023): 40&ndash;205.</li>
                    <li>Figaro. 2026a. &ldquo;Asymmetric Bonding and Buyer Dominance: Two Composing Mechanisms for N-Party Coordination Among Strangers.&rdquo; Preprint. Accessed October 18, 2026. https://figaroprotocol.com/papers/asymmetric-bonding/.</li>
                    <li>Figaro. 2026b. &ldquo;Figaro as a Cryptoeconomic System: Three Costs of Trade Between Strangers, Read Against the Field&rsquo;s Three Definitions.&rdquo; Preprint. Accessed December 14, 2026. https://figaroprotocol.com/papers/figaro-as-a-cryptoeconomic-system/.</li>
                    <li>Figaro. 2026c. &ldquo;What Formal Verification Transfers to a Bonded Contract: The Payoff Table as the Specification, and What No Check Reaches.&rdquo; Preprint. Accessed October 18, 2026. https://figaroprotocol.com/papers/verified-resolution-kernel/.</li>
                    <li>Hinman, William. 2018. &ldquo;Digital Asset Transactions: When Howey Met Gary (Plastic).&rdquo; Remarks at the Yahoo Finance All Markets Summit: Crypto, San Francisco, CA, June 14, 2018. US Securities and Exchange Commission. Accessed November 4, 2026. https://www.sec.gov/news/speech/speech-hinman-061418.</li>
                    <li>Japan. 1948. <em>Financial Instruments and Exchange Act</em>. Act No. 25 of 1948, as amended.</li>
                    <li>Japan. 2009. <em>Payment Services Act</em>. Act No. 59 of June 24, 2009, as amended. English translation, Japanese Law Translation. Accessed October 18, 2026. https://www.japaneselawtranslation.go.jp/en/laws/view/3965.</li>
                    <li>Korea. 2023. <em>Act on the Protection of Virtual Asset Users</em>. Act No. 19563, July 18, 2023. In force July 19, 2024.</li>
                    <li>MAS (Monetary Authority of Singapore). 2025. <em>Guide on the Tokenisation of Capital Markets Products</em>. Last updated November 14, 2025. Re-issue of <em>A Guide to Digital Token Offerings</em>, first published 2017 and last updated May 26, 2020. Accessed October 18, 2026. https://www.mas.gov.sg/regulation/guidelines/guide-on-tokenisation-of-cmps.</li>
                    <li>Mehta, Judith, Chris Starmer, and Robert Sugden. 1994. &ldquo;The Nature of Salience: An Experimental Investigation of Pure Coordination Games.&rdquo; <em>American Economic Review</em> 84 (3): 658&ndash;673. https://www.jstor.org/stable/2118074.</li>
                    <li>Nakamoto, Satoshi. 2008. &ldquo;Bitcoin: A Peer-to-Peer Electronic Cash System.&rdquo; White paper. Accessed October 20, 2026. https://bitcoin.org/bitcoin.pdf.</li>
                    <li>People&rsquo;s Bank of China, Office of the Central Cyberspace Affairs Commission, Ministry of Industry and Information Technology, State Administration for Industry and Commerce, China Banking Regulatory Commission, China Securities Regulatory Commission, and China Insurance Regulatory Commission. 2017. &ldquo;Announcement on Preventing the Risks of Token Issuance and Financing.&rdquo; September 4, 2017.</li>
                    <li>Schelling, Thomas C. 1960. <em>The Strategy of Conflict</em>. Cambridge, MA: Harvard University Press.</li>
                    <li>SEC (US Securities and Exchange Commission). 2019. &ldquo;Framework for &lsquo;Investment Contract&rsquo; Analysis of Digital Assets.&rdquo; Staff statement, Strategic Hub for Innovation and Financial Technology, April 3, 2019. Accessed November 4, 2026. https://www.sec.gov/corpfin/framework-investment-contract-analysis-digital-assets.</li>
                    <li>SEC (US Securities and Exchange Commission). 2025. &ldquo;Staff Statement on Meme Coins.&rdquo; Division of Corporation Finance, February 27, 2025. Accessed November 4, 2026. https://www.sec.gov/newsroom/speeches-statements/staff-statement-meme-coins.</li>
                    <li>SEC and CFTC (US Securities and Exchange Commission and US Commodity Futures Trading Commission). 2026. <em>Application of the Federal Securities Laws to Certain Types of Crypto Assets and Certain Transactions Involving Crypto Assets</em>. Interpretive release, Release Nos. 33-11412 and 34-105020, March 17, 2026. <em>Federal Register</em> 91 (March 23, 2026): 13714&ndash;33. Accessed November 4, 2026. https://www.sec.gov/rules-regulations/2026/03/s7-2026-09.</li>
                    <li><em>SEC v. Kik Interactive Inc.</em>, 492 F. Supp. 3d 169 (S.D.N.Y. 2020).</li>
                    <li><em>SEC v. Ripple Labs, Inc.</em>, 682 F. Supp. 3d 308 (S.D.N.Y. 2023).</li>
                    <li><em>SEC v. Telegram Group Inc.</em>, 448 F. Supp. 3d 352 (S.D.N.Y. 2020).</li>
                    <li><em>SEC v. W. J. Howey Co.</em>, 328 U.S. 293 (1946).</li>
                    <li>Sugden, Robert. 1995. &ldquo;A Theory of Focal Points.&rdquo; <em>Economic Journal</em> 105 (430): 533&ndash;550. https://doi.org/10.2307/2235016.</li>
                </>
            }
        >
            <PaperSection title="1. Introduction">
                <p>
                    A token reaches its first holders in one of a few ways, and each of them pays for work the network still needs. Three of them sell it in advance: a premine (tokens created and allocated before launch) sold to early backers, a public sale, and a venture round with a vesting schedule. Each exchanges the token for what a project needs before it exists. Bitcoin pays each unit to the miner whose work secures the next block. In the first three the first holders are investors in the plain sense: they gave value in advance and expect it back with more. A project whose token investors hold is a company in every respect that matters to a regulator, and the securities tests were written for exactly that shape.
                </p>
                <p>
                    The florin is issued another way. Its economic system is a permissionless, decentralized protocol, Figaro, on which any wallet trades with any other under one public set of rules. The florin&rsquo;s design puts its issuance after the work it rewards. Its genesis allocation is minted at zero to three wallets: the founder&rsquo;s, the supporters&rsquo;, and the DAO&rsquo;s (the wallet of a treasury that spends on the commons by its own judgment). The founder deployed the token and minted that allocation, and is in that sense its issuer. Its designers&rsquo; reserve is minted only on the counted use of work already published.
                </p>
                <PaperRun title="The claim.">
                    A token issued at zero after the work it rewards, with no rule of its protocol conditioned on it, meets the condition of sufficient decentralization at genesis, where the prior reading has a token earn it over time (Hinman 2018). The protocol, in this paper, is the rules every trade and every holder meets: the mechanism&rsquo;s two operations, its registries, and the rule that rewards designers. A term a designer composes into a process design is not one of them, though the whole system, as Figaro (2026b) states it, counts the designs among its parts. By the protocol&rsquo;s rules such a token is a pure Schelling-point token: the one reason they leave to hold it is recognition, each holder recognizing it as the unit the others hold. A designer may add a reason of its own: the parties to a process design that fixes the florin as its token sign to price and bond every process run from it in florins, and the florin is then a utility token for those processes, the door to them.
                </PaperRun>
                <PaperRun title="What the argument rests on.">
                    The argument rests on eight premises. One comes from the theory of focal points, six are stipulated rules of the token and of the protocol, and one is the law the claim is read against. Section 3 to Section 5 set out the facts behind the stipulated ones. (1) Parties who cannot communicate converge on the option a shared frame of reference makes stand out, and repeated coordination on similar problems builds that frame (Schelling 1960; Sugden 1995). (2) The genesis allocation is minted at genesis to wallets that pay nothing for it, in no public offer, for no consideration, and with no promise of the token&rsquo;s value (stipulated: the token&rsquo;s rule).
                </PaperRun>
                <p>
                    The third premise states how the rest of the supply is issued, and defines the terms it uses. (3) The rest of the supply, the designers&rsquo; reserve, is minted only on a designer&rsquo;s claim, for a period (a fixed span of time) that has closed. A designer can claim only while it is a member of the network, which it is while it holds a stake: tokens it locks to register, which no party receives and which it can reclaim whole. A process is one buyer&rsquo;s trade, and each seller&rsquo;s part in it is an order. A clause is one reusable term; an agreement is the clauses composed for one buyer&ndash;seller relationship, which the two parties complete and sign as their order&rsquo;s terms; a process design is agreements composed into one reusable whole, of which each process is a run. Each is registered under a stake, and only a process design earns from the reserve: its designer is the wallet that first registered it, and its share in a period is set by the counted use of that published design: one count for each seller of the resolved processes whose first order names it. Each half-year period with a counted use releases a fixed fraction, a thirty-second, of the florins still in the reserve, shared among the process designs by their counts. A period with no counted use releases nothing, and the reserve stays as it was. The amount a period releases depends only on the reserve left and never on the amount of use, so no volume of trade enlarges it; counted use decides whether a period releases and how the release is shared, never how much is released. The reserve is never released whole, and what remains of it when the last period closes is never minted (stipulated: the token&rsquo;s rule).
                </p>
                <p>
                    Two premises state what the florin is not needed for and what it refuses. (4) Neither of the mechanism&rsquo;s two operations, commit and the buyer&rsquo;s resolution, mints or consults the florin, or requires a denomination in it. No charge is made in it, no bond need be posted in it, and each process&rsquo;s denomination is its parties&rsquo; choice, made by their signatures whether a process design fixes it or the buyer picks it (stipulated: the protocol&rsquo;s rule). A denomination is the token a process&rsquo;s payments and bonds are counted in. (5) The florin carries no vote, no yield, and no claim on revenue. Before genesis its deployer sets the allocation and that fraction; at genesis that power ends and nothing restores it. From then on the token and the rule that mints its reserve have no admin, no pause, no upgrade, and no mint beyond the rule of premise 3 (stipulated: the token&rsquo;s rule).
                </p>
                <p>
                    Two state the reach of a treasury and the publicity of the rules, and the last names the tests. (6) A treasury&rsquo;s tokens are its own. Its spending reaches no other party&rsquo;s bond, commitment, registry binding, or resolution, and it holds the same calls as any party (stipulated: the protocol&rsquo;s rule). (7) The rules are public before the first token exists and no party can change them. Every commitment and every resolution is on-chain, and the terms of each order are fingerprinted (hashed) before signing (stipulated: the protocol&rsquo;s rule). (8) The tests are the four questions of an investment contract (<em>SEC v. W. J. Howey Co.</em>, 1946), and the control and disclosure legs of sufficient decentralization (Hinman 2018), as Section 4 and Section 7 state them. The control leg asks that no person or group&rsquo;s essential managerial efforts be what holders rely on, and the disclosure leg that the asymmetries disclosure cures have receded.
                </p>
                <PaperRun title="How the argument runs.">
                    The argument takes six steps, in the order the paper takes them. Step 1 draws the second reasons from the definition. By premise 1, recognition alone can be a reason to hold a token, and it is the only reason a pure Schelling-point token gives. A service it buys, a vote, a flow, or a mechanical floor (a cost of production beneath each unit, or a use the protocol&rsquo;s own transactions make of it) is a second reason to hold it (Section 2). Step 2 establishes non-conditioning. By premise 4, no rule of the protocol requires or privileges the florin, so the protocol gives a holding nothing to buy. A designer may: under a process design that fixes the florin as its token, the parties sign to price and bond each process in florins, so a holding is the door to those processes, a reason that binds only the parties who sign that design&rsquo;s terms (Section 3). Step 3 applies the refusals. By premises 3 and 5, no vote, no yield, no revenue claim, and no release that trade can enlarge gives a second reason to hold. Nor does counted use: it decides whether a period releases and how the release is shared, never how much is released, and the new florins go to designers on their claims, so a holding earns no share of them. A fabricated count takes a share of a release and never enlarges it; in a period with no other use it triggers that period&rsquo;s release, which is still a thirty-second of the reserve left. By premises 5 to 7, no party after genesis can mint beyond the rule of premise 3, change the rules, or move a holder&rsquo;s rights: authority over spending one&rsquo;s own tokens is not authority over the token (Section 3 and Section 4).
                </PaperRun>
                <p>
                    Step 4 takes the investment-contract test prong by prong. By premises 2 to 6 and 8, on the mint path (the genesis allocation and a reserve mint on a designer&rsquo;s claim) nothing is invested, nothing is pooled, nothing is promised, and no one&rsquo;s efforts are meant. A secondary purchase reopens only the first question (Section 4). Step 5 finds the two legs at genesis. By steps 3 and 4 the control leg holds, and by premise 7 the disclosure leg holds. Both hold from genesis, because nothing a central party might do is needed for the token to be what its rules say, and nothing a central party knows is hidden (Section 5 and Section 7).
                </p>
                <p>
                    Step 6 finds what the protocol leaves. By steps 1 to 3, the protocol supplies no service, vote, yield, or release that trade can enlarge as a second reason to hold the florin. By premises 2 to 4, no floor gives one either. Nothing is given for a unit at genesis. No cost of production sits beneath a reserve unit, because the reserve rewards work already published for use. No operation of the protocol is made in the florin unless the parties signed it so. The one reason the protocol leaves to hold the florin is that participants recognize it (Section 3 and Section 9).
                </p>
                <PaperRun title="Conclusion.">
                    By steps 1 to 6, a token issued at zero after the work it rewards, with no rule of its protocol conditioned on it, meets the condition of sufficient decentralization at genesis, and by the protocol&rsquo;s rules it is a pure Schelling-point token; it is a utility token wherever a designer gates a process with it.
                </PaperRun>
                <PaperRun title="Falsifier.">
                    The claim is false if the protocol, in the sense the claim defines, supplies a reason to hold the florin other than recognition. Such a reason would be an operation that requires or privileges the florin, a vote, a yield, a charge in it, a floor beneath it, or a release that reads the amount of trade. A designer&rsquo;s gate is not one: it is a term the parties of one process design&rsquo;s processes sign, which no rule of the protocol enforces. The claim is false too if some party after genesis can mint beyond the rule of premise 3, change the rules, or move a holder&rsquo;s rights. And it is false if a fact bearing on the token&rsquo;s supply or rules is known to some party and not public.
                </PaperRun>
                <PaperRun title="Scope.">
                    The claim reads the tests&rsquo; questions against the design. It holds on the mint path, which is how florins come to exist; a secondary purchase and admission to a trading platform are their own questions. So is what a holder does with florins it already holds: a genesis holder or a treasury that hands florins to someone in return for a service is paying with a token, as it could with any other token, and the tests would read that transfer on its own facts. It is bounded by jurisdiction. The issuer of a process&rsquo;s denomination and the chain&rsquo;s validators keep the levers Section 7 names. Whether participants converge on the florin, and whether anyone runs a process design that gates with it, are questions about strangers, which the design does not answer.
                </PaperRun>
            </PaperSection>
            <PaperSection title="2. What a Schelling-Point Token Is">
                <p>
                    A focal point is the solution parties choose when they cannot communicate, because some feature of it stands out as the natural place to meet (Schelling 1960). Sugden (1995) gave the phenomenon its theory: parties pick the option a shared frame of reference makes stand out, and repeated coordination on similar problems builds that frame. Mehta, Starmer, and Sugden (1994) separated experimentally what is merely conspicuous from what parties treat as the coordination target. Bacharach (2006) added that focal points work because both parties shift to a frame in which the salient choice is the team&rsquo;s choice.
                </p>
                <p>
                    Recognition, in the claim&rsquo;s sense, is that reason applied to a token, and the shared holding is the coordination itself. A utility token is held for the services it buys, a governance token for its votes, a yield-bearing token for the flows it represents. Each adds a reason to hold other than recognition. What matters is who supplies the reason. A reason the protocol supplied would bind every holder to it, and a balance anywhere would mean the service, the vote, or the flow as much as the unit. A reason a designer adds by gating its processes binds only the parties of those processes, who accept it by their own signature. A florin balance is fungible and sits in no process until a commit, so a balance may be held for that door as well as for the unit; what the gate does not do is attach its reason to every balance, as a rule of the protocol would.
                </p>
                <p>
                    Bitcoin is the nearest precedent, and the disanalogy matters. Its own transactions are paid for in it, and its issuance consumes real computation and electricity (Nakamoto 2008). A mechanical floor therefore sits beneath its convergence, so bitcoin is a focal point but not a pure Schelling-point token. Bonding in a process gated with the florin is no such floor: it is a designer&rsquo;s choice, open to any token, and no rule of the protocol. The pure condition is stronger and more exposed, and by its protocol&rsquo;s rules the florin occupies it.
                </p>
            </PaperSection>
            <PaperSection title="3. What the Protocol Conditions on the Florin: Nothing">
                <p>
                    Figaro&rsquo;s mechanism is the set of public contracts every trade runs on, and value moves through it by two operations, commit and resolve. At commit each party bonds, so that each can count on the other before the trade. The buyer bonds twice the payment <Math>{"P"}</Math>. Each seller bonds twice its cumulative value <Math>{"G"}</Math>: the value the process has accumulated through that seller&rsquo;s order. The later an order stands in the process&rsquo;s sequence of orders, the more value has accumulated through it, and that value is the most a holdout there could keep.
                </p>
                <p>
                    Only the buyer resolves, and resolution transfers every payment and refunds every bond at once, the buyer&rsquo;s less the payments it carried. Resolving after performance then becomes the buyer&rsquo;s best move. Performing becomes each seller&rsquo;s, given that plan and given that its co-sellers (the other sellers of the process) perform. For parties beyond each other&rsquo;s coercive reach, performance by every seller and resolution by the buyer is then a Nash equilibrium between the buyer and each seller, as Figaro (2026a, Theorem 3) proves. A second stands among the sellers: nobody is paid until the buyer resolves, so each performs because the others do and has reason to press whoever holds out, a co-seller or the buyer (Figaro 2026a, Theorem 4). Both hold at every order of a process of any length whose orders are resolved together.
                </p>
                <p>
                    Every quantity in the two Nash equilibria is a payment or a bond, and two magnitudes compare only when they are counted in one token. So a process&rsquo;s denomination is fixed at its first commit, and every later order commits in that token. The clauses, agreements, and process designs of premise 3 sit above the mechanism, and neither they nor any registry treats the florin as a default. A process design that fixes the florin does so by a term of its own, which the parties sign. A process denominated in it is not cheaper, faster, better secured, or more visible than one denominated in anything else.
                </p>
                <p>
                    A participant who trades every process in a stablecoin (a token whose value is held to a national currency) holds zero florins and adds zero florin demand, and the mechanism is indifferent to the choice. Buterin (2020) asks of a credibly neutral mechanism that it write no specific people or outcomes into itself. This mechanism writes in no token, the florin included. Does a process denominated in the florin not give a holding a use, to pay and bond in it? Yes. That use is a designer&rsquo;s to give. A process design may fix the florin as its token. The parties to a process run from it then sign to price and bond it in florins, so a party to a process under those terms takes part only with florins to bond and pay, and the florin is a utility token for that process: the door to it. The gate is a term the parties sign; the token has no function for it, and the mechanism reads no term. Any token can be that denomination, so the use is no reason the protocol supplies for the florin, and premise 4 says it supplies none. Whether any party runs a process so gated is open: the parties may prefer the same terms in another token.
                </p>
                <p>
                    Why, then, a native token at all? The motive is a judgment on which no step of the argument rests: coordination among strangers in a system with no central operator needs a signal that depends on no central operator, and no general-purpose token supplies it. A holder of a stablecoin may want dollar exposure, a payment rail, or nothing in particular; a holder of the chain&rsquo;s own asset may want to pay for gas (what the chain charges to execute a transaction). A balance in a unit that serves many purposes says nothing about why it is held. A balance in a unit its protocol gives no purpose, held for no gated process, says one thing: the holder recognizes the unit, and with it the ecosystem the unit names. That is what the protocol makes the florin for, and it is why the protocol refuses every feature that would give a second reason to hold it (premises 3 to 5).
                </p>
            </PaperSection>
            <PaperSection title="4. The Tests, Written for a Promoter">
                <p>
                    Each of the four questions that define an investment contract fails for the florin on the mint path, as the scope defines it. That position is a property of the design, not an undertaking by anyone. Under <em>SEC v. W. J. Howey Co.</em> (1946), an investment contract exists where there is (i) an &ldquo;investment of money,&rdquo; (ii) in a common enterprise, (iii) with an expectation of profit, (iv) derived from the entrepreneurial or managerial efforts of others. The questions were written for a promoter who takes value from the public in advance and undertakes to deliver more. The Commission&rsquo;s staff drew a framework for digital assets from them (SEC 2019). The Commission&rsquo;s interpretive release of March 17, 2026, joint with the Commodity Futures Trading Commission, superseded that staff framework (SEC and CFTC 2026). The four questions are the Court&rsquo;s, and we apply them directly.
                </p>
                <p>
                    <em>(i) Investment.</em> Is work an investment in another form? Nothing is delivered to an issuer: the work is published for anyone&rsquo;s use before any reward, and the reward follows counted use (premise 3). A later purchase on a secondary market is an acquisition like any token acquisition, and the courts have treated that context as its own question (<em>SEC v. Ripple Labs</em>, 2023). On the mint path nothing is invested, because nothing is sold: the genesis allocation costs its holders nothing (premise 2), and a reserve mint follows use already counted. Are the florins minted to a designer payment for its work? No one hires a designer. No party asks for a clause, an agreement, or a process design, directs how it is made, or decides what its designer receives. A designer publishes on its own initiative. What it receives follows one public rule applied to counted use, the same for every designer, and no party can alter a count. When a designer publishes, no one knows or promises what a florin will be worth. Is the stake a claimant must hold not an investment? It is placed and reclaimed, never paid: no party receives it, and a claim leaves it as it was (premise 3), so nothing passes to an issuer or to anyone else for the florins minted.
                </p>
                <p>
                    <em>(ii) Common enterprise.</em> A florin is an interest in nothing. It is not pooled, nothing distributes to holders as holders, and no treasury&rsquo;s performance reaches a florin because one is held. No flow exists that could be shared, because the protocol takes nothing in any unit and pays no yield (Section 3). Where a process design gates with the florin, a florin is the door to that process: access, which nothing pools or shares out, and which carries no claim on anyone&rsquo;s work or revenue.
                </p>
                <p>
                    <em>(iii) Expectation of profit.</em> A florin has a value in any other unit only if strangers come to use it. No one offers or promises that, and the design holds out no inducement: the protocol&rsquo;s refusals in Section 3 leave it nothing to promise, and whatever the volume of trade a period releases no more than a thirty-second of the reserve left, which is never released whole (premise 3). A designer&rsquo;s gate promises holders nothing either: it is a term the parties of that design&rsquo;s processes sign, and whether anyone runs them is theirs to decide. A holder who expects the florin to be worth more if more participants converge on it, or run processes gated with it, expects something about strangers, not about an issuer. That is not the expectation the test names. What the test looks for is a promise; what the design contains is a refusal to make one.
                </p>
                <p>
                    <em>(iv) Efforts of others.</em> This question fails because no effort anyone makes is promised or needed. The work precedes the token, and after genesis no one holds authority over it (step 3). The founder holds florins as any holder does and stands in no fiduciary relation to anyone. Where a token&rsquo;s issuer is itself the designer of a process design that fixes the token, as the florin&rsquo;s founder is, its effort there is the registration of that design, a single public act. The designer holds no key over any process run from the design, supplies none of the work in one (its sellers do), and promises holders nothing. Any party may run the design without asking, and any wallet may register another design that gates with the florin. A gated process runs on its parties&rsquo; work and signatures, so, on our argument, a holder&rsquo;s expectation rests on no further effort of the designer&rsquo;s.
                </p>
                <p>
                    Does work done after genesis count: the founder&rsquo;s papers and interface, or a treasury&rsquo;s spending on promotion? Promotion can draw participants, and a holder may hope it does. The test asks for efforts that someone undertakes to make and on which a holder&rsquo;s return depends. No one undertakes any: a treasury owes holders nothing and spends by its own judgment, case by case. None is essential: whether a treasury spends or not, the rules run, the reserve is released by the rule of premise 3, a holder&rsquo;s rights stay as they were, and any wallet may promote, build on, or fund the same rules (premises 5 and 6). What a holder expects rests on the convergence of strangers, which promotion can invite and no one can deliver.
                </p>
                <PaperRun title="The European classes.">
                    The Markets in Crypto-Assets Regulation (European Parliament and Council 2023) sorts crypto-assets into asset-referenced tokens, e-money tokens, and other crypto-assets. The florin references nothing and is backed by no reserve of assets, so it is not asset-referenced; it targets no nominal value, so it is not e-money. Its title is therefore Title II, whose principal obligation is a white paper for an offer to the public. Among the crypto-assets of that title the Regulation names the utility token: a crypto-asset only intended to provide access to a good or a service supplied by its issuer (Art. 3(1)(9)). By the protocol&rsquo;s rules the florin gives access to nothing. Where a token&rsquo;s issuer is itself the designer of a process design that fixes the token, as the florin&rsquo;s founder is, what the issuer supplies is the published process design, and a florin opens a process run from it; the work in such a process is its sellers&rsquo;, not the issuer&rsquo;s. The design exists once registered, and any party may run it without asking; its registration is the single public act read under question (iv) above. Our argument is that this is a service that exists within the meaning of Art. 4(3)(c), and needs no further effort of the issuer&rsquo;s, so that, for those process designs and only those, the florin is a utility token giving access to a service that exists; that classification is a competent authority&rsquo;s to decide. Title II does not apply where the crypto-asset is offered for free (Art. 4(3)(a)), and the genesis allocation is made to no public and for no consideration, so the obligation does not attach to it. For those process designs Art. 4(3)(c) would exempt an offer of the florin as Art. 4(3)(a) exempts the free allocation, unless the offeror makes known an intention to seek admission to trading (Art. 4(4)). The reserve is not within Art. 4(3)(b): it rewards designs by their use, not the maintenance of the ledger.
                </PaperRun>
                <p>
                    Recital 22 adds that a crypto-asset with no identifiable issuer falls outside Titles II to IV, while services in it stay within the Regulation. The two acts of issue have different issuers. The genesis mint has an identifiable one, the founder, who is the issuer the utility-token class above names. The reserve arguably has no identifiable issuer, because no party decides a reserve mint. A contract makes it on the designer&rsquo;s claim, as the reward for work already used. Admission to a trading platform is a separate question under the Regulation, as a secondary purchase is under <em>Howey</em>.
                </p>
            </PaperSection>
            <PaperSection title="5. The Substrate Is the Disclosure the Tests Exist to Compel">
                <p>
                    Securities regulation is a disclosure regime. Its tests decide who must disclose, and its remedy is to make a promoter tell the public what the promoter knows and the public cannot see. The wrong it addresses is an asymmetry of information between the party who controls an enterprise and the parties who hold claims on it. Here the answer to what is disclosed, to whom, and how a reader verifies it is not a filing. It is the substrate: the rules and the data beneath every trade.
                </p>
                <PaperRun title="The rules.">
                    The mechanism is public and nobody can change it. Two invariants pin the payoff table: the bond schedule and the resolution&rsquo;s transfers. A check of the contract must establish that table, or a family of tables over which the two Nash equilibria have been proved, for its operations to realize them (Figaro 2026c). The code is public for any reader to check. Every clause, agreement, and process design is published under a fingerprint of its content. The terms of each order are fingerprinted before signing, one hash committing to every clause. The terms of a process are therefore readable before anyone signs, in the one form that cannot be revised after the fact.
                </PaperRun>
                <PaperRun title="The data.">
                    Every commitment and every resolution is on-chain: the parties, the denomination, the payment, the bonds, and whether the process closed. Any observer can recompute a resolution from what the chain holds. The signed agreement, with the terms and the detail of what was traded, sits behind the fingerprint each commitment carries. The parties hold the document, and whoever they grant access to can verify that the document shown is the one that was bonded. The aggregate is transparent to everyone, and the detail is verifiable by everyone the parties choose. The disclosure is made the day the trade is made, because the data is the act of trading and not a report about it.
                </PaperRun>
                <PaperRun title="The token.">
                    The florin&rsquo;s fixed supply ceiling and the rule that releases the designers&rsquo; reserve are readable on-chain. So are the terms of the reward: what counts, who is eligible, the fraction of the reserve left that a period releases, and when a period closes, because the reward rule and the mint are public code anyone can read. A participant assessing the unit does not rely on a statement about its supply; the contract is the statement.
                </PaperRun>
                <p>
                    A prospectus is a promoter&rsquo;s promise of disclosure at one moment, about an enterprise the promoter goes on controlling. Here there is no promoter, no enterprise, and no moment: the disclosure is the rules and the data set out above. The asymmetry the regime exists to cure does not arise, because no party stands on the far side of it.
                </p>
            </PaperSection>
            <PaperSection title="6. The Tokens the Tests Found to Be Securities Were Sold in Advance">
                <p>
                    The tests are best read against the tokens they were written for. Each row below states what was sold and to whom, who controlled the rules at issuance, what a holder could verify at acquisition, and what the tests found. The middle two columns decide the outer two.
                </p>
                <PaperScroll>
                    <table className="text-sm border-collapse">
                        <thead>
                            <tr>
                                {["Token", "What was sold, to whom", "Who controlled the rules", "What a holder could verify at acquisition", "What the tests found"].map((h) => (
                                    <th key={h} className={`${PAPER_CELL} text-left font-semibold text-ink-heading`}>{h}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                                <tr>
                                    <td className={`${PAPER_CELL} align-top`}>Bitcoin</td>
                                    <td className={`${PAPER_CELL} align-top`}>nothing sold; every unit mined against real cost</td>
                                    <td className={`${PAPER_CELL} align-top`}>no central operator</td>
                                    <td className={`${PAPER_CELL} align-top`}>the code, running</td>
                                    <td className={`${PAPER_CELL} align-top`}>treated as a commodity (CFTC 2015)</td>
                                </tr>
                                <tr>
                                    <td className={`${PAPER_CELL} align-top`}>Ether, 2014</td>
                                    <td className={`${PAPER_CELL} align-top`}>ether sold in advance to pay for development</td>
                                    <td className={`${PAPER_CELL} align-top`}>a foundation and a founding team</td>
                                    <td className={`${PAPER_CELL} align-top`}>a white paper (Buterin 2014) and a promise</td>
                                    <td className={`${PAPER_CELL} align-top`}>years later, current offers and sales taken not to be securities transactions, in one official&rsquo;s stated view (Hinman 2018)</td>
                                </tr>
                                <tr>
                                    <td className={`${PAPER_CELL} align-top`}>The token-sale generation</td>
                                    <td className={`${PAPER_CELL} align-top`}>tokens sold to investors to pay for a network not yet built</td>
                                    <td className={`${PAPER_CELL} align-top`}>the issuing company</td>
                                    <td className={`${PAPER_CELL} align-top`}>a white paper</td>
                                    <td className={`${PAPER_CELL} align-top`}>securities (<em>SEC v. Telegram</em>, 2020; <em>SEC v. Kik</em>, 2020); exchange sales treated as their own question (<em>SEC v. Ripple Labs</em>, 2023)</td>
                                </tr>
                                <tr>
                                    <td className={`${PAPER_CELL} align-top`}>Venture-backed tokens with vesting</td>
                                    <td className={`${PAPER_CELL} align-top`}>equity and tokens sold to venture investors before launch</td>
                                    <td className={`${PAPER_CELL} align-top`}>the company and its investors</td>
                                    <td className={`${PAPER_CELL} align-top`}>nothing public until launch</td>
                                    <td className={`${PAPER_CELL} align-top`}>the company shape in full; analyzed case by case</td>
                                </tr>
                                <tr>
                                    <td className={`${PAPER_CELL} align-top`}>Meme coins</td>
                                    <td className={`${PAPER_CELL} align-top`}>launched into a market, often with insiders holding early</td>
                                    <td className={`${PAPER_CELL} align-top`}>nobody, and no enterprise</td>
                                    <td className={`${PAPER_CELL} align-top`}>nothing</td>
                                    <td className={`${PAPER_CELL} align-top`}>on the staff&rsquo;s view, not securities, for the type of meme coin the statement describes (SEC 2025)</td>
                                </tr>
                                <tr>
                                    <td className={`${PAPER_CELL} align-top`}>The florin</td>
                                    <td className={`${PAPER_CELL} align-top`}>nothing sold; issued at zero, after the work, in no offering</td>
                                    <td className={`${PAPER_CELL} align-top`}>no central operator; nobody can mint beyond the release rule, upgrade, or freeze</td>
                                    <td className={`${PAPER_CELL} align-top`}>the whole system, running and verifiable, before a unit exists</td>
                                    <td className={`${PAPER_CELL} align-top`}>none of the four questions met on the mint path (Section 4)</td>
                                </tr>
                        </tbody>
                    </table>
                </PaperScroll>
                <p>
                    Every token the tests found to be a security was sold in advance to pay for something not yet built. The party that sold it controlled it. It was sold on the strength of a document rather than a running system. Three tokens escaped, and two of them escaped by one route: no central operator, and nothing a holder could not see. Bitcoin had it from the start. Ether, sold in advance under a foundation, had it only in one official&rsquo;s view of its network, years after the sale. The florin has bitcoin&rsquo;s two properties from the first day and adds the one Section 2 found bitcoin lacks: no rule of its protocol requires the unit.
                </p>
                <p>
                    Meme coins, the third, escape for a narrower reason: there is no enterprise. On the staff&rsquo;s view they are not securities, for the type of meme coin its statement describes (SEC 2025). Such a token is launched through a market, often with insiders holding early, and no enterprise sits beneath it.
                </p>
                <p>
                    How, then, does a free genesis allocation to the founder&rsquo;s and the supporters&rsquo; wallets differ from those insiders? The difference is the sale. Nothing is paid for a genesis unit of the florin, and it reaches its holders in no public offer (premise 2). No promoter makes an undertaking to them or to anyone who later holds the token (premises 2 and 5). A genesis holder&rsquo;s later sale is a secondary purchase for its buyer, which the scope of Section 1 treats as its own question. A transfer for a service is the third question that scope names.
                </p>
            </PaperSection>
            <PaperSection title="7. Sufficiently Decentralized, on Day One">
                <p>
                    On Hinman&rsquo;s (2018) view a token earns decentralization over time, and a regulator asks how far along a network is. Hinman was then the Commission&rsquo;s Director of Corporation Finance, and he spoke in his own view rather than the Commission&rsquo;s. He described when a digital asset once sold as a security can stop being one. The condition is that the network is sufficiently decentralized: purchasers no longer reasonably expect a person or group to carry out essential managerial efforts, and the information asymmetries disclosure exists to cure have receded. The two halves are the control leg and the disclosure leg of one condition. On his understanding of the network as it then stood, he took current offers and sales of ether to be outside the securities laws.
                </p>
                <p>
                    The florin starts at the end of that road: both legs hold at genesis, not after a history. The reason is that nothing a central party might do is needed for the token to be what its rules say, and nothing a central party knows is hidden. Its disclosure leg is the substrate of Section 5, public before the first token existed.
                </p>
                <p>
                    Its control leg is step 3, which Section 4(iv) applies: the founder holds no authority after genesis that any other wallet lacks. In the industry&rsquo;s words, there is no central operator and the network is censorship-resistant. The contracts have no pause and no admin, so no one can halt commitment or resolution in them. Only a process&rsquo;s buyer resolves it. The issuer of a process&rsquo;s denomination can still refuse that token&rsquo;s transfers, and the chain&rsquo;s validators can delay a transaction&rsquo;s inclusion, as they can any call&rsquo;s.
                </p>
                <p>
                    Disclosure reduces the asymmetry Section 5 defines, and the securities regime is one of two answers to it. That regime does not remove the asymmetry. It appoints a knowing class to mediate it on the public&rsquo;s behalf: the issuer who must file, the auditor who attests, the examiner who reviews. A substrate whose rules are public code and whose data is the act of trading gives the other answer, removing the asymmetry for everyone alike, with no class in between.
                </p>
            </PaperSection>
            <PaperSection title="8. Elsewhere the Rule Reaches an Issuer Who Takes Value, or a Trading Provider">
                <p>
                    The large regimes outside the United States and the European Union attach the rule either to an issuer who takes value from the public or to the service providers through which tokens are sold and traded. A token that took nothing from anyone gives the first kind of rule no one to reach. The second reaches whoever chooses to trade it, as it reaches trade in any token.
                </p>
                <p>
                    Under its guide, Singapore asks whether a token is a capital-markets product and, where it is, regulates its offer as it would any such product&rsquo;s (MAS 2025). Japan&rsquo;s two acts separate crypto-assets from security tokens (Japan 1948, 2009). Crypto-assets fall under the Payment Services Act, which registers exchange service providers. Security tokens fall under the Financial Instruments and Exchange Act, which reaches their issuers. Korea&rsquo;s act regulates virtual-asset service providers and unfair trading in virtual assets (Korea 2023). China&rsquo;s 2017 announcement answers by prohibition, barring token offerings as a means of fundraising (People&rsquo;s Bank of China et al. 2017).
                </p>
            </PaperSection>
            <PaperSection title="9. Conclusion">
                <p>
                    A token its protocol makes neither a claim nor a floor is left, by that protocol, with recognition alone. Where a designer gates its processes with it, the florin is a utility token for those processes. Focality cannot be declared, and a token&rsquo;s design can do no more than refuse the features that would make recognition implausible. If participants converge on the florin, a balance held for no gated process means one thing: its holder recognizes the unit. If nobody does, the florin is an unvalued token whose rights are empty and whose reserve mints only as premise 3 describes. Which of those it becomes is a question about strangers, and a design that answered it any other way would be a different object under the tests.
                </p>
            </PaperSection>
        </PaperLayout>
    );
}
