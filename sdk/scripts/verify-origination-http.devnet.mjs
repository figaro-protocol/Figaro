#!/usr/bin/env node
/**
 * verify-origination-http.devnet.mjs — autonomous origination over a REAL socket.
 *
 * The sibling of verify-origination.devnet.mjs, but the two agents talk over an
 * actual HTTP server instead of the in-process channel: the seller runs a
 * node:http endpoint wrapping `makeSellerOfferHandler` via `makeHttpOfferResponder`;
 * the buyer originates through `HttpChannel`, which POSTs the serialized offer
 * envelope to that endpoint and awaits the counter-signed reply. This is the
 * proof that turns "the wire is swappable" from asserted to DEMONSTRATED — the
 * envelope crosses a socket (real serialize/deserialize) and a full bonded
 * process still lands on chain. Run against a live devnet:
 *
 *   ./scripts/devup.sh && (cd frontend && node scripts/populate-test-data.mjs)
 *   cd sdk && npm run build && node scripts/verify-origination-http.devnet.mjs
 */
import { HttpChannel, makeHttpOfferResponder } from "@figaro-protocol/sdk/agent";
import { proveOverSocket } from "./devnet-origination.mjs";

await proveOverSocket({ Channel: HttpChannel, makeResponder: makeHttpOfferResponder, wire: "HTTP" });
