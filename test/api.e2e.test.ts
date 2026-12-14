// End-to-end tests against a real PostgreSQL and Redis (see the README).
// Skipped when DATABASE_URL is not set.
import "reflect-metadata";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module.js";
import { loadConfig } from "../src/config.js";
import { setupApp } from "../src/setup-app.js";
import { verifySignature } from "../src/deliveries/signature.js";
import { PrismaService } from "../src/prisma/prisma.service.js";

interface Received {
  headers: IncomingHttpHeaders;
  body: string;
}

const enabled = Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("Webhook Delivery API (e2e)", () => {
  let app: INestApplication;
  let receiver: Server;
  let receiverUrl: string;
  const received: Received[] = [];
  /** Failures still to answer, per request path, to test retries without touching other tests. */
  const failures = new Map<string, number>();
  let apiKey: string;

  const http = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${apiKey}` });

  async function waitFor<T>(check: () => Promise<T | undefined>, timeoutMs = 15_000): Promise<T> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const value = await check();
      if (value !== undefined) return value;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("Timed out");
  }

  beforeAll(async () => {
    receiver = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const left = failures.get(req.url ?? "") ?? 0;
        if (left > 0) {
          failures.set(req.url ?? "", left - 1);
          res.writeHead(503).end();
          return;
        }
        received.push({ headers: req.headers, body });
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
    receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hooks`;

    const config = { ...loadConfig(), maxAttempts: 3, retryBaseMs: 200, retryMaxMs: 1000, allowPrivateUrls: true, allowInsecureUrls: true };
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(config)] }).compile();
    app = setupApp(moduleRef.createNestApplication());
    await app.init();

    const res = await http().post("/v1/projects").send({ name: "E2E Store" }).expect(201);
    apiKey = res.body.apiKey;
  });

  afterAll(async () => {
    if (app) {
      await app.get(PrismaService).project.deleteMany({ where: { name: "E2E Store" } });
      await app.close();
    }
    receiver?.close();
  });

  it("reports health", async () => {
    await http().get("/health").expect(200, { status: "ok", database: "up" });
  });

  it("rejects requests without a valid API key", async () => {
    await http().get("/v1/endpoints").expect(401);
    await http().get("/v1/endpoints").set("Authorization", "Bearer whk_not_a_real_key_000000000").expect(401);
  });

  it("validates input", async () => {
    await http().post("/v1/endpoints").set(auth()).send({ url: receiverUrl, eventTypes: ["Not Valid"] }).expect(400);
    await http().post("/v1/endpoints").set(auth()).send({ url: "ftp://x", eventTypes: ["*"] }).expect(400);
    await http().post("/v1/events").set(auth()).send({ type: "order.created", payload: "text", extra: 1 }).expect(400);
  });

  it("delivers a signed event to the subscribed endpoint only", async () => {
    const orders = await http().post("/v1/endpoints").set(auth()).send({ url: receiverUrl, eventTypes: ["order.*"] }).expect(201);
    await http().post("/v1/endpoints").set(auth()).send({ url: receiverUrl + "/invoices", eventTypes: ["invoice.paid"] }).expect(201);
    expect(orders.body.secret).toMatch(/^whsec_/);

    const event = await http().post("/v1/events").set(auth()).send({ type: "order.created", payload: { orderId: "1042" } }).expect(201);
    expect(event.body.deliveries).toHaveLength(1);

    const hit = await waitFor(async () => received.find((r) => r.headers["webhook-id"] === event.body.deliveries[0].id));
    expect(hit.headers["webhook-event"]).toBe("order.created");
    expect(verifySignature(orders.body.secret, hit.body, String(hit.headers["webhook-signature"]))).toBe(true);
    expect(JSON.parse(hit.body)).toMatchObject({ id: event.body.id, type: "order.created", data: { orderId: "1042" } });

    const detail = await waitFor(async () => {
      const res = await http().get(`/v1/events/${event.body.id}`).set(auth());
      return res.body.deliveries[0].status === "SUCCEEDED" ? res.body : undefined;
    });
    expect(detail.deliveries[0].attempts).toBe(1);
  });

  it("returns the first event for a repeated idempotency key", async () => {
    const send = () => http().post("/v1/events").set(auth()).set("Idempotency-Key", "order-77").send({ type: "order.paid", payload: { orderId: "77" } }).expect(201);
    const first = await send();
    const second = await send();
    expect(second.body.id).toBe(first.body.id);
    expect(second.body.duplicate).toBe(true);
  });

  it("retries failed deliveries and succeeds", async () => {
    await http().post("/v1/endpoints").set(auth()).send({ url: receiverUrl + "/flaky", eventTypes: ["shipment.sent"] }).expect(201);
    failures.set("/hooks/flaky", 2);
    const event = await http().post("/v1/events").set(auth()).send({ type: "shipment.sent", payload: { orderId: "9" } }).expect(201);
    const delivery = await waitFor(async () => {
      const res = await http().get(`/v1/events/${event.body.id}`).set(auth());
      return res.body.deliveries[0].status === "SUCCEEDED" ? res.body.deliveries[0] : undefined;
    });
    expect(delivery.attempts).toBe(3);
  });

  it("marks a delivery dead after the last attempt, then retries it by hand", async () => {
    await http().post("/v1/endpoints").set(auth()).send({ url: receiverUrl + "/down", eventTypes: ["refund.created"] }).expect(201);
    failures.set("/hooks/down", 3);
    const event = await http().post("/v1/events").set(auth()).send({ type: "refund.created", payload: { orderId: "5" } }).expect(201);
    const id = event.body.deliveries[0].id;
    await waitFor(async () => {
      const res = await http().get("/v1/deliveries?status=DEAD").set(auth());
      return res.body.data.find((d: { id: string }) => d.id === id);
    });

    await http().post(`/v1/deliveries/${id}/retry`).set(auth()).expect(201);
    await waitFor(async () => {
      const res = await http().get("/v1/deliveries?status=SUCCEEDED").set(auth());
      return res.body.data.find((d: { id: string }) => d.id === id);
    });
  });

  it("pages through lists with a cursor", async () => {
    const page1 = await http().get("/v1/events?limit=2").set(auth()).expect(200);
    expect(page1.body.data).toHaveLength(2);
    const page2 = await http().get(`/v1/events?limit=2&cursor=${page1.body.nextCursor}`).set(auth()).expect(200);
    expect(page2.body.data[0].id).not.toBe(page1.body.data[1].id);
  });
});
