import { type CanActivate, type ExecutionContext, Injectable, UnauthorizedException, createParamDecorator } from "@nestjs/common";
import type { Request } from "express";
import { PrismaService } from "../prisma/prisma.service.js";
import { hashApiKey, looksLikeApiKey } from "./api-key.js";

export interface AuthedRequest extends Request {
  projectId?: string;
}

/** Accepts `Authorization: Bearer whk_...` and attaches the project to the request. */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization ?? "";
    const [scheme, key] = header.split(" ");
    if (scheme !== "Bearer" || !key || !looksLikeApiKey(key)) {
      throw new UnauthorizedException("Missing or malformed API key");
    }
    const project = await this.prisma.project.findUnique({ where: { apiKeyHash: hashApiKey(key) }, select: { id: true } });
    if (!project) throw new UnauthorizedException("Invalid API key");
    req.projectId = project.id;
    return true;
  }
}

export const ProjectId = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => {
  const id = ctx.switchToHttp().getRequest<AuthedRequest>().projectId;
  if (!id) throw new UnauthorizedException();
  return id;
});
