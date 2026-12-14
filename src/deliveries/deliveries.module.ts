import { BullModule } from "@nestjs/bullmq";
import { BadRequestException, Controller, Get, type DynamicModule, Injectable, Module, NotFoundException, Param, Post, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { IsEnum, IsOptional, IsString } from "class-validator";
import { PrismaService } from "../prisma/prisma.service.js";
import { ApiKeyGuard, ProjectId } from "../auth/api-key.guard.js";
import { PageQuery, pageArgs, toPage } from "../common/pagination.js";
import { DELIVERY_QUEUE, DeliveryQueue } from "./delivery-queue.js";
import { DeliveryProcessor } from "./delivery.processor.js";

const STATUSES = ["PENDING", "SUCCEEDED", "FAILED", "DEAD"] as const;

class DeliveryQuery extends PageQuery {
  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsEnum(STATUSES)
  status?: (typeof STATUSES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  endpointId?: string;
}

@Injectable()
export class DeliveriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: DeliveryQueue,
  ) {}

  async list(projectId: string, q: DeliveryQuery) {
    const { limit, args } = pageArgs(q);
    const rows = await this.prisma.delivery.findMany({
      where: { endpoint: { projectId }, status: q.status, endpointId: q.endpointId },
      orderBy: { createdAt: "desc" },
      include: { event: { select: { id: true, type: true } } },
      ...args,
    });
    return toPage(rows, limit);
  }

  async retry(projectId: string, id: string) {
    const delivery = await this.prisma.delivery.findFirst({ where: { id, endpoint: { projectId } } });
    if (!delivery) throw new NotFoundException("Delivery not found");
    if (delivery.status === "SUCCEEDED") throw new BadRequestException("Delivery already succeeded");
    // A manual retry starts a fresh round of attempts.
    const updated = await this.prisma.delivery.update({ where: { id }, data: { status: "PENDING", attempts: 0, nextAttemptAt: null } });
    await this.queue.schedule(id, `manual-${Date.now()}`);
    return updated;
  }
}

@ApiTags("Deliveries")
@ApiBearerAuth()
@UseGuards(ApiKeyGuard)
@Controller("v1/deliveries")
export class DeliveriesController {
  constructor(private readonly deliveries: DeliveriesService) {}

  @Get()
  @ApiOperation({ summary: "List deliveries, newest first", description: "Filter by status to find failing or dead deliveries." })
  list(@ProjectId() projectId: string, @Query() q: DeliveryQuery) {
    return this.deliveries.list(projectId, q);
  }

  @Post(":id/retry")
  @ApiOperation({ summary: "Retry a failed or dead delivery now" })
  retry(@ProjectId() projectId: string, @Param("id") id: string) {
    return this.deliveries.retry(projectId, id);
  }
}

@Module({})
export class DeliveriesModule {
  static register(options: { runWorker: boolean }): DynamicModule {
    return {
      module: DeliveriesModule,
      imports: [BullModule.registerQueue({ name: DELIVERY_QUEUE })],
      controllers: [DeliveriesController],
      providers: [DeliveryQueue, DeliveriesService, ...(options.runWorker ? [DeliveryProcessor] : [])],
      exports: [DeliveryQueue],
    };
  }
}
