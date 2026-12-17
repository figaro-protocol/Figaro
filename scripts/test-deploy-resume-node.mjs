// A node that stops taking transactions part way through a deploy, for
// scripts/test-deploy-resume.sh.
//
//   node scripts/test-deploy-resume-node.mjs <port> <fork url on 127.0.0.1> <transactions let through>
//
// Every request goes to the fork, until the given number of transactions has
// gone; each later transaction is answered with an HTTP 500 and goes nowhere.
// A read always goes through.
import http from "node:http";

const [, , port, fork, letThrough] = process.argv;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(fork ?? "")) throw new Error("the fork must be on this machine");
let left = Number(letThrough);

http.createServer((req, res) => {
    const parts = [];
    req.on("data", (part) => parts.push(part));
    req.on("end", async () => {
        const body = Buffer.concat(parts).toString();
        const transactions = (body.match(/"method"\s*:\s*"eth_send(Raw)?Transaction"/g) ?? []).length;
        if (transactions > 0 && left <= 0) {
            console.log("refused a transaction");
            res.writeHead(500, { "content-type": "text/plain" }).end("the node takes no more transactions");
            return;
        }
        left -= transactions;
        try {
            const answer = await fetch(fork, { method: "POST", headers: { "content-type": "application/json" }, body });
            res.writeHead(answer.status, { "content-type": "application/json" }).end(Buffer.from(await answer.arrayBuffer()));
        } catch (err) {
            res.writeHead(502).end(String(err));
        }
    });
}).listen(Number(port), "127.0.0.1", () => console.log(`listening on ${port}`));
