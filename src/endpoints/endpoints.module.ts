import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags, PartialType } from "@nestjs/swagger";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsOptional, IsString, Length, Matches } from "class-validator";
import { PrismaService } from "../prisma/prisma.service.js";
import { ApiKeyGuard, ProjectId } from "../auth/api-key.guard.js";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { assertSafeUrl, UnsafeUrlError } from "../deliveries/url-guard.js";
import { generateSecret } from "../deliveries/signature.js";
import { PageQuery, pageArgs, toPage } from "../common/pagination.js";

export const EVENT_TYPE_PATTERN = /^(\*|[a-z0-9_]+(\.[a-z0-9_]+)*(\.\*)?)$/;

export class CreateEndpointDto {
  @ApiProperty({ example: "https://example.com/webhooks" })
  @IsString()
  @Length(1, 2048)
  url: string;

  @ApiPropertyOptional({ example: "Order sync" })
  @IsOptional()
  @IsString()
  @Length(0, 200)
  description?: string;

  @ApiProperty({ example: ["order.created", "order.*"], description: "Event types to receive. `*` receives everything, `order.*` everything under order." })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @Matches(EVENT_TYPE_PATTERN, { each: true, message: "event types look like order.created, order.* or *" })
  eventTypes: string[];
}

export class UpdateEndpointDto extends PartialType(CreateEndpointDto) {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

const publicFields = { id: true, url: true, description: true, eventTypes: true, enabled: true, createdAt: true, updatedAt: true } as const;

@Injectable()
export class EndpointsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private async checkUrl(url: string) {
    try {
      await assertSafeUrl(url, this.config);
    } catch (e) {
      if (e instanceof UnsafeUrlError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  async create(projectId: string, dto: CreateEndpointDto) {
    await this.checkUrl(dto.url);
    const endpoint = await this.prisma.endpoint.create({
      data: { projectId, url: dto.url, description: dto.description, eventTypes: dto.eventTypes, secret: generateSecret() },
    });
    // The signing secret is returned on creation and on rotation only.
    return { ...pick(endpoint), secret: endpoint.secret };
  }

  async list(projectId: string, q: PageQuery) {
    const { limit, args } = pageArgs(q);
    const rows = await this.prisma.endpoint.findMany({ where: { projectId }, orderBy: { createdAt: "desc" }, select: publicFields, ...args });
    return toPage(rows, limit);
  }

  async get(projectId: string, id: string) {
    const endpoint = await this.prisma.endpoint.findFirst({ where: { id, projectId }, select: publicFields });
    if (!endpoint) throw new NotFoundException("Endpoint not found");
    return endpoint;
  }

  async update(projectId: string, id: string, dto: UpdateEndpointDto) {
    await this.get(projectId, id);
    if (dto.url) await this.checkUrl(dto.url);
    return this.prisma.endpoint.update({ where: { id }, data: dto, select: publicFields });
  }

  async rotateSecret(projectId: string, id: string) {
    await this.get(projectId, id);
    const endpoint = await this.prisma.endpoint.update({ where: { id }, data: { secret: generateSecret() } });
    return { ...pick(endpoint), secret: endpoint.secret };
  }

  async remove(projectId: string, id: string) {
    await this.get(projectId, id);
    await this.prisma.endpoint.delete({ where: { id } });
  }
}

function pick<T extends Record<keyof typeof publicFields, unknown>>(e: T) {
  const { id, url, description, eventTypes, enabled, createdAt, updatedAt } = e;
  return { id, url, description, eventTypes, enabled, createdAt, updatedAt };
}

@ApiTags("Endpoints")
@ApiBearerAuth()
@UseGuards(ApiKeyGuard)
@Controller("v1/endpoints")
export class EndpointsController {
  constructor(private readonly endpoints: EndpointsService) {}

  @Post()
  @ApiOperation({ summary: "Register a webhook endpoint", description: "Returns the signing secret once. Use it to verify the `webhook-signature` header." })
  create(@ProjectId() projectId: string, @Body() dto: CreateEndpointDto) {
    return this.endpoints.create(projectId, dto);
  }

  @Get()
  @ApiOperation({ summary: "List endpoints" })
  list(@ProjectId() projectId: string, @Query() q: PageQuery) {
    return this.endpoints.list(projectId, q);
  }

  @Get(":id")
  @ApiOperation({ summary: "Get an endpoint" })
  get(@ProjectId() projectId: string, @Param("id") id: string) {
    return this.endpoints.get(projectId, id);
  }

  @Patch(":id")
  @ApiOperation({ summary: "Update an endpoint, or pause it with enabled: false" })
  update(@ProjectId() projectId: string, @Param("id") id: string, @Body() dto: UpdateEndpointDto) {
    return this.endpoints.update(projectId, id, dto);
  }

  @Post(":id/rotate-secret")
  @ApiOperation({ summary: "Replace the signing secret" })
  rotate(@ProjectId() projectId: string, @Param("id") id: string) {
    return this.endpoints.rotateSecret(projectId, id);
  }

  @Delete(":id")
  @HttpCode(204)
  @ApiOperation({ summary: "Delete an endpoint and its delivery history" })
  async remove(@ProjectId() projectId: string, @Param("id") id: string) {
    await this.endpoints.remove(projectId, id);
  }
}

@Module({ controllers: [EndpointsController], providers: [EndpointsService] })
export class EndpointsModule {}
