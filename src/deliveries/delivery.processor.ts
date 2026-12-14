import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Inject, Logger } from "@nestjs/common";
import type { Job } from "bullmq";
import { PrismaService } from "../prisma/prisma.service.js";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { DELIVERY_QUEUE, DeliveryQueue, type DeliveryJob } from "./delivery-queue.js";
import { SIGNATURE_HEADER, signPayload } from "./signature.js";
import { isSuccess, retryDelayMs } from "./backoff.js";
import { assertSafeUrl } from "./url-guard.js";

const MAX_ERROR_LENGTH = 500;

@Processor(DELIVERY_QUEUE, { concurrency: 10 })
export class DeliveryProcessor extends WorkerHost {
  private readonly logger = new Logger(DeliveryProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: DeliveryQueue,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    super();
  }

  async process(job: Job<DeliveryJob>): Promise<void> {
    const delivery = await this.prisma.delivery.findUnique({
      where: { id: job.data.deliveryId },
      include: { endpoint: true, event: true },
    });
    if (!delivery || delivery.status === "SUCCEEDED" || delivery.status === "DEAD") return;

    const attempt = delivery.attempts + 1;
    const body = JSON.stringify({
      id: delivery.event.id,
      type: delivery.event.type,
      createdAt: delivery.event.createdAt.toISOString(),
      data: delivery.event.payload,
    });
    const timestamp = Math.floor(Date.now() / 1000);

    let statusCode: number | null = null;
    let error: string | null = null;
    try {
      if (!delivery.endpoint.enabled) throw new Error("Endpoint is disabled");
      await assertSafeUrl(delivery.endpoint.url, this.config);
      const res = await fetch(delivery.endpoint.url, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
        headers: {
          "content-type": "application/json",
          "user-agent": "webhook-delivery-api/1.0",
          "webhook-id": delivery.id,
          "webhook-event": delivery.event.type,
          "webhook-timestamp": String(timestamp),
          [SIGNATURE_HEADER]: signPayload(delivery.endpoint.secret, body, timestamp),
        },
        body,
      });
      statusCode = res.status;
      await res.body?.cancel();
      if (!isSuccess(res.status)) error = `Receiver answered ${res.status}`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }

    const now = new Date();
    if (!error) {
      await this.prisma.delivery.update({
        where: { id: delivery.id },
        data: { status: "SUCCEEDED", attempts: attempt, lastStatusCode: statusCode, lastError: null, lastAttemptAt: now, deliveredAt: now, nextAttemptAt: null },
      });
      return;
    }

    const dead = attempt >= this.config.maxAttempts;
    const delay = dead ? 0 : retryDelayMs(attempt, this.config.retryBaseMs, this.config.retryMaxMs);
    await this.prisma.delivery.update({
      where: { id: delivery.id },
      data: {
        status: dead ? "DEAD" : "FAILED",
        attempts: attempt,
        lastStatusCode: statusCode,
        lastError: error.slice(0, MAX_ERROR_LENGTH),
        lastAttemptAt: now,
        nextAttemptAt: dead ? null : new Date(now.getTime() + delay),
      },
    });
    if (dead) {
      this.logger.warn(`Delivery ${delivery.id} gave up after ${attempt} attempts: ${error}`);
    } else {
      await this.queue.schedule(delivery.id, attempt + 1, delay);
    }
  }
}
