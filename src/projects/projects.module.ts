import { Body, Controller, HttpCode, Module, Post } from "@nestjs/common";
import { ApiCreatedResponse, ApiOperation, ApiProperty, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { IsString, Length } from "class-validator";
import { PrismaService } from "../prisma/prisma.service.js";
import { generateApiKey } from "../auth/api-key.js";

class CreateProjectDto {
  @ApiProperty({ example: "Acme Store" })
  @IsString()
  @Length(1, 100)
  name: string;
}

@ApiTags("Projects")
@Controller("v1/projects")
export class ProjectsController {
  constructor(private readonly prisma: PrismaService) {}

  @Post()
  @HttpCode(201)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: "Create a project and get its API key", description: "The API key is returned only once. Store it safely; only a hash is kept on the server." })
  @ApiCreatedResponse({ schema: { example: { id: "cm4...", name: "Acme Store", apiKey: "whk_..." } } })
  async create(@Body() dto: CreateProjectDto) {
    const { key, hash, hint } = generateApiKey();
    const project = await this.prisma.project.create({ data: { name: dto.name, apiKeyHash: hash, apiKeyHint: hint } });
    return { id: project.id, name: project.name, apiKey: key, createdAt: project.createdAt };
  }
}

@Module({ controllers: [ProjectsController] })
export class ProjectsModule {}
