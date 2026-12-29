# Lexicon

Nouns and their definitions. One name per thing.

## Figaro specific terminology

**agreement** — A merkle tree of clauses. It defines the relationship between a buyer and a seller. Its design is saved on IPFS and registered in the list of keys (`KeyRegistry`) under the agreement kind, keyed by its merkle root, the `agreementHash`, with its CID, for designers to reuse in process designs. Completed at checkout, it is a new tree whose merkle root, the `checkoutHash`, commits to the parties' data; the commitment carries the root, never the data.

**attestation** — A statement a party signs with its wallet, during the process, about a clause of its agreement. The chain accepts it only from the process's buyer or one of its sellers, only before resolution, and only once the clause is proved in the `checkoutHash`; it keeps the hash of the content, never the content, and checks who signed it and what it is bound to, never whether it is true.

**belonging rosette** — The figure that draws the tokens and the process designs a wallet stands in, on a member's page and, for any wallet, on the data explorer's wallet layer: a ring for each token and a ring for each process design, a design that pins a token drawn inside that token's ring. It is read when the page is opened and stored nowhere, from three sources told apart: what the member's profile names, what the wallet took part in among the orders read, and the balances asked for. A wallet with no member profile has the last two. It is a reading of signals made by use, as a market is, and grants and refuses nothing.

**clause** — A term in an agreement. Its spec is saved on IPFS and registered in the list of keys under the clause kind, with its key and its CID, for designers to reuse in agreements.

**commitment** — The object a buyer and a seller both sign, one for each order of a process: the parties, the token, the payment, the process's running total, the `checkoutHash`, a salt and a commit deadline, past which it can no longer be committed. `FigaroCore` accepts it with both signatures and locks both bonds.

**composition** — How anything here is built, on both sides of the Core. Internal: clauses composed into agreements and agreements into process designs — the designer's act, over the Core without touching it — and a process design instantiated as a process at checkout. External, on-chain: plugging a process into another contract on the chain — a swap, a payment splitter, a dispute resolution forum. External, off-chain: meeting a legal or regulatory norm with the data a process leaves — an EU electronic invoice, ESG reporting, GDPR, taxation. Composition is what makes the protocol a network instead of a silo.

**Core** — The four contracts every trade runs on. `FigaroCore` holds each bond on the direct path and resolves a process when its buyer calls it. `CommitmentTypes` defines the commitment each party signs and how it is hashed for signing. `AttestationCoordinator` binds what a party attests to the agreement it signed. `FigaroBatchVerifier` accepts a validity proof of many processes, nets each party's deposits and payouts across them, and moves only the difference in one transaction.

**market** — The value that flows through, and is captured by, a process design, a token, or the two together: the payments committed under it and the payments transferred at resolution, each counted in its own token. A market is read from the chain by whoever reads it and held by no one as a list: none is stored, none is an input to a commitment or a resolution, and two readers may draw the same events differently. A token marks a market in two ways, and both are signals; the Core reads neither. A seller's profile names the tokens of the communities and markets it takes part in or supports. A designer's token gate pins one token in a process design, and the same token may gate several, to form an economy around access to an asset or a class of assets: every payment and bond of a process run from that design is in that token, each party locks its bond in it, and by taking part a wallet, with the assets behind it, signals that it stands in that market. A token-gated process design marks a market out most clearly, since the design and the token then name the same flow. Tokens are assets, valued in fiat currency, never money, and a market is no venue, order book or price list: nothing sits in the centre. "The market" in the heading of the table below is the outside word, commerce as people at large speak of it; this entry is Figaro's own noun.

**mechanism** — One of the two designs a trade is held together by. Asymmetric bonding, at commit, works between the buyer and each seller: each locks a bond worth more than what it could gain by breaking its word. Buyer dominance with atomic resolution, at the close, works among the sellers of a process: only the buyer resolves, and every order resolves together or none does.

**Nash equilibrium** — A set of plans in which each party's plan is its best reply to the others'. The protocol has two, one for each mechanism. Between the buyer and each seller, the seller performs and the buyer resolves once it has. Among the sellers, each performs because the others do, since every payment and every bond wait on all of them. Never "the equilibrium" alone: it hides that there are two. `THEORY.md`

**process** — A merkle tree of agreements, designed once and run many times. Its design, the process design, has one leaf per agreement, each verifiable by a merkle proof; when the design carries terms that belong to the whole process, one further leaf holds them, and that leaf is not an agreement. The design is saved on IPFS and registered in the list of keys under the process design kind, keyed by its merkle root, the `processDesignHash`, with its CID, and every run of it reuses it. A run is opened by a buyer's first commitment, extended by each further commitment in the same token, and ended by the buyer's resolution. The Core identifies a run by the hash of its first commitment, the `processId`, and holds its buyer, its token, its running total and its open commitments.

**refund** — The return of a bond to the party that locked it, at resolution: each seller's whole, the buyer's less the payments it carried. Only a bond is ever refunded; a payment transfers.

**resolution** — The buyer's one act that ends a process: a call on the direct path, a signed operation on the batch path. It must name every open order of the process, and in one transaction every payment transfers and every bond is refunded. Only the buyer can make it, and it is final.

**stake** — The tokens a wallet locks in a registry to register: as a member, or a clause, an agreement or a process design. A reader shows a registration while its stake is locked. After a withdrawal what the chain recorded stays, and showing the registration is each reader's choice.

## Words from the law and the market

These words are not Figaro's nouns. A sentence uses one only when it tells the law's or the market's side, and it names Figaro's counterpart beside it; every other sentence uses Figaro's noun.

| The outside word | Its outside sense | Figaro's counterpart |
|---|---|---|
| `contract`, `terms` | the parties' binding promise and what it says | the agreement: every trade is an agreement |
| `Ricardian contract` | Ian Grigg's term: one document that is a contract a person can read as on paper and a program can parse as data, digitally signed, and identified by its hash, which every record of a transaction under it carries | the agreement a builder designs, with one thing a Ricardian contract alone does not have: the Core secures the consideration. Each clause's spec holds prose for a person and fields for a program, the buyer and the seller sign the commitment, the commitment carries the agreement's hash, the `checkoutHash`, and the Core holds both bonds until the buyer resolves |
| `offer` | the first party's proposal | the buyer's signature over the commitment; in a dispatch race, the buyer's unsigned draft, which each candidate counter-signs as its availability and the buyer's signature on one of them then selects |
| `acceptance` | the other party's assent | the seller's counter-signature; in a dispatch race, the buyer's signature on the one counter-signed draft it selects |
| `mutual assent` | a meeting of minds | the Core's check of both signatures at commit |
| `negotiation` | bargaining over the terms | design and selection: the designer composes, the seller binds, the buyer selects |
| `consideration` | the value given in exchange | the payment |
| `capacity` | legal status: age, authority | a wallet that can sign and fund its bond |
| `legality` | a condition of validity | a clause that composes in, or a forum ruling on the data |
| `warranty`, `representation` | a promise about a fact | an attestation |
| `refund` (commerce) | a payment reversed | a refund: only of a bond, at resolution |
| `deposit`, `collateral`, `escrow` | tokens held as security by someone | the bond: the Core holds it, and no third party does |
| `fee`, `levy` | a charge or a tax | none in the protocol: the Core takes nothing. `order fee` names the charge this project's tools add to an order they send (`docs/DESIGN_DECISIONS.md` § 62) |
| `dispute resolution`, `arbitration` | a third party ruling on a disagreement between the parties | one of the agreement's terms: a dispute resolution clause the designer composes in names the forum. Like every clause, agreement and process, it is there to reduce the information asymmetries between the parties. The two mechanisms come first and bring the cost of a dispute down, since keeping one's word is each party's best reply; the clause then opens the way to any manner of dispute resolution the participants hold to be just. A design can compose more than one: for example a Kleros court as the lowest instance, and beside it the clause that names the applicable law and a forum for recourse. A forum rules on the data the parties disclose to it while the process stands open, and never resolves the process, which only the buyer does |
| `peer enforcement` | members of a group pressing one another to perform, as in group lending | buyer dominance with atomic resolution, among the sellers of one process, co-sellers who signed nothing with each other and owe nothing for one another: no payment transfers and no bond is refunded until every seller has performed and the buyer resolves, so each seller presses whoever holds out. It holds for one process only |
| `data ownership`, `self-sovereign data` | a person's control over the records about them | the content of a trade stays with the wallets that produced it, and the chain holds only its fingerprints. Its holder seals it, discloses part of it, or sells it in a trade of its own (`DATA_LAYER.md`) |
| `breach` | walking away, at a price | a move that leaves the party worse off than keeping its word |
| `remedy` | compensation after the fact | put right before the buyer resolves |
| `enforcement` | the state compelling performance | the two Nash equilibria: keeping one's word is each party's best reply, between the buyer and each seller and among the sellers |
| `subordination` | another party deciding what an asset is used for, a person's labor included, and taking what that use returns; title is separate | none: the asset's own wallet decides its use trade by trade and keeps what it produces |
