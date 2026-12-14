// A tiny webhook receiver for local testing. No dependencies.
//   WEBHOOK_SECRET=whsec_... node scripts/receiver.mjs
// FAIL_FIRST=2 answers 500 to the first two requests, to watch the retries.
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const port = Number(process.env.RECEIVER_PORT ?? 4000);
const secret = process.env.WEBHOOK_SECRET ?? "";
let failFirst = Number(process.env.FAIL_FIRST ?? 0);

function verify(body, header, toleranceSeconds = 300) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=").map((s) => s.trim())));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1) return false;
  if (Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${body}`).digest();
  const given = Buffer.from(parts.v1, "hex");
  return expected.length === given.length && timingSafeEqual(expected, given);
}

createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const signature = req.headers["webhook-signature"] ?? "";
    const valid = secret ? verify(body, String(signature)) : "no WEBHOOK_SECRET set";
    if (failFirst > 0) {
      failFirst -= 1;
      console.log(`✗ ${req.headers["webhook-event"]} · answering 500 on purpose (${failFirst} left)`);
      res.writeHead(500).end();
      return;
    }
    console.log(`✓ ${req.headers["webhook-event"]} · id ${req.headers["webhook-id"]} · signature valid: ${valid}`);
    console.log(`  ${body}`);
    res.writeHead(valid === false ? 401 : 200).end();
  });
}).listen(port, () => console.log(`Receiver on http://localhost:${port}`));
