import { Body, Controller, Get, Headers, Injectable, Module, NotFoundException, Param, Post, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { IsObject, IsOptional, IsString, Length, Matches } from "class-validator";
import { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { ApiKeyGuard, ProjectId } from "../auth/api-key.guard.js";
import { PageQuery, pageArgs, toPage } from "../common/pagination.js";
import { DeliveriesModule } from "../deliveries/deliveries.module.js";
import { DeliveryQueue } from "../deliveries/delivery-queue.js";
import { matchesEventType } from "./matching.js";

const EVENT_TYPE = /^[a-z0-9_]+(\.[a-z0-9_]+)*$/;

export class CreateEventDto {
  @ApiProperty({ example: "order.created" })
  @IsString()
  @Length(1, 100)
  @Matches(EVENT_TYPE, { message: "type looks like order.created" })
  type: string;

  @ApiProperty({ example: { orderId: "1042", total: 129.9, currency: "BRL" } })
  @IsObject()
  payload: Record<string, unknown>;
}

class EventQuery extends PageQuery {
  @ApiPropertyOptional({ example: "order.created" })
  @IsOptional()
  @IsString()
  type?: string;
}

@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: DeliveryQueue,
  ) {}

  /**
   * Stores the event, creates one delivery per matching enabled endpoint and queues them.
   * The same idempotency key returns the first event instead of sending it twice.
   */
  async publish(projectId: string, dto: CreateEventDto, idempotencyKey?: string) {
    if (idempotencyKey) {
      const existing = await this.findByKey(projectId, idempotencyKey);
      if (existing) return { ...existing, duplicate: true };
    }

    const endpoints = await this.prisma.endpoint.findMany({ where: { projectId, enabled: true }, select: { id: true, eventTypes: true } });
    const targets = endpoints.filter((e) => e.eventTypes.some((p) => matchesEventType(p, dto.type)));

    let event;
    try {
      event = await this.prisma.event.create({
        data: {
          projectId,
          type: dto.type,
          payload: dto.payload as Prisma.InputJsonValue,
          idempotencyKey,
          deliveries: { create: targets.map((t) => ({ endpointId: t.id })) },
        },
        include: { deliveries: { select: { id: true, endpointId: true, status: true } } },
      });
    } catch (e) {
      // Two requests with the same key at the same moment: the second one loses the race.
      if (idempotencyKey && e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const existing = await this.findByKey(projectId, idempotencyKey);
        if (existing) return { ...existing, duplicate: true };
      }
      throw e;
    }

    await Promise.all(event.deliveries.map((d) => this.queue.schedule(d.id, 1)));
    return { ...event, duplicate: false };
  }

  private findByKey(projectId: string, idempotencyKey: string) {
    return this.prisma.event.findUnique({
      where: { projectId_idempotencyKey: { projectId, idempotencyKey } },
      include: { deliveries: { select: { id: true, endpointId: true, status: true } } },
    });
  }

  async list(projectId: string, q: EventQuery) {
    const { limit, args } = pageArgs(q);
    const rows = await this.prisma.event.findMany({ where: { projectId, type: q.type }, orderBy: { createdAt: "desc" }, ...args });
    return toPage(rows, limit);
  }

  async get(projectId: string, id: string) {
    const event = await this.prisma.event.findFirst({
      where: { id, projectId },
      include: { deliveries: { orderBy: { createdAt: "asc" } } },
    });
    if (!event) throw new NotFoundException("Event not found");
    return event;
  }
}

@ApiTags("Events")
@ApiBearerAuth()
@UseGuards(ApiKeyGuard)
@Controller("v1/events")
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Post()
  @ApiOperation({ summary: "Publish an event", description: "Every enabled endpoint subscribed to the event type gets a signed delivery." })
  @ApiHeader({ name: "Idempotency-Key", required: false, description: "Send the same key again and the first event is returned instead of a new one." })
  publish(@ProjectId() projectId: string, @Body() dto: CreateEventDto, @Headers("idempotency-key") idempotencyKey?: string) {
    const key = idempotencyKey?.trim().slice(0, 200) || undefined;
    return this.events.publish(projectId, dto, key);
  }

  @Get()
  @ApiOperation({ summary: "List events, newest first" })
  list(@ProjectId() projectId: string, @Query() q: EventQuery) {
    return this.events.list(projectId, q);
  }

  @Get(":id")
  @ApiOperation({ summary: "Get an event with its deliveries" })
  get(@ProjectId() projectId: string, @Param("id") id: string) {
    return this.events.get(projectId, id);
  }
}

@Module({})
export class EventsModule {
  static register(options: { runWorker: boolean }) {
    return {
      module: EventsModule,
      imports: [DeliveriesModule.register(options)],
      controllers: [EventsController],
      providers: [EventsService],
    };
  }
}
