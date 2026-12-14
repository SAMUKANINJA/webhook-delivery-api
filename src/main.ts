import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { loadConfig } from "./config.js";
import { setupApp } from "./setup-app.js";

async function bootstrap() {
  const config = loadConfig();
  const app = setupApp(await NestFactory.create(AppModule.register(config)));
  await app.listen(config.port);
  Logger.log(`API on http://localhost:${config.port} · docs on http://localhost:${config.port}/docs`, "Bootstrap");
}

void bootstrap();
