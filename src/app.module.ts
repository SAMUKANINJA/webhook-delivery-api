import { BullModule } from "@nestjs/bullmq";
import { type DynamicModule, Global, Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { Redis } from "ioredis";
import { APP_CONFIG, type AppConfig } from "./config.js";
import { PrismaModule } from "./prisma/prisma.module.js";
import { ProjectsModule } from "./projects/projects.module.js";
import { EndpointsModule } from "./endpoints/endpoints.module.js";
import { EventsModule } from "./events/events.module.js";
import { HealthModule } from "./health/health.module.js";

@Global()
@Module({})
class ConfigModule {
  static forRoot(config: AppConfig): DynamicModule {
    return { module: ConfigModule, providers: [{ provide: APP_CONFIG, useValue: config }], exports: [APP_CONFIG] };
  }
}

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
        // BullMQ needs a ready-made client under native ESM. Workers need maxRetriesPerRequest: null.
        BullModule.forRoot({ connection: new Redis(config.redisUrl, { maxRetriesPerRequest: null }) }),
        PrismaModule,
        ProjectsModule,
        EndpointsModule,
        EventsModule.register({ runWorker: config.runWorker }),
        HealthModule,
      ],
      providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
    };
  }
}
