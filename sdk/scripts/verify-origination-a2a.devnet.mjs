#!/usr/bin/env node
/**
 * verify-origination-a2a.devnet.mjs — autonomous origination over the A2A wire.
 *
 * The sibling of verify-origination.devnet.mjs, but the two agents talk over an
 * actual HTTP server instead of the in-process channel: the seller runs a
 * node:http endpoint wrapping `makeSellerOfferHandler` via `makeA2aOfferResponder`
 * (the JSON-RPC `message/send` wire); the buyer originates through `A2aChannel`,
 * which sends the offer as an A2A data part
 * envelope to that endpoint and awaits the counter-signed reply. This is the
 * proof that turns "the wire is swappable" from asserted to DEMONSTRATED — the
 * envelope crosses a socket (real serialize/deserialize) and a full bonded
 * process still lands on chain. Run against a live devnet:
 *
 *   ./scripts/devup.sh && (cd frontend && node scripts/populate-test-data.mjs)
 *   cd sdk && npm run build && node scripts/verify-origination-http.devnet.mjs
 */
import { A2aChannel, makeA2aOfferResponder } from "@figaro-protocol/sdk/agent";
import { proveOverSocket } from "./devnet-origination.mjs";

await proveOverSocket({ Channel: A2aChannel, makeResponder: makeA2aOfferResponder, wire: "A2A" });
