import { InjectQueue } from "@nestjs/bullmq";
import { Injectable } from "@nestjs/common";
import type { Queue } from "bullmq";

export const DELIVERY_QUEUE = "deliveries";

export interface DeliveryJob {
  deliveryId: string;
}

@Injectable()
export class DeliveryQueue {
  constructor(@InjectQueue(DELIVERY_QUEUE) private readonly queue: Queue<DeliveryJob>) {}

  /** Schedules one attempt. The time in the job id keeps a manual retry from clashing with old jobs. */
  async schedule(deliveryId: string, attempt: number | string, delayMs = 0) {
    await this.queue.add("deliver", { deliveryId }, {
      jobId: `${deliveryId}-${attempt}-${Date.now()}`,
      delay: delayMs,
      attempts: 1,
      removeOnComplete: 1000,
      removeOnFail: 5000,
    });
  }
}
