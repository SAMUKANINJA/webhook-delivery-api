import { type INestApplication, ValidationPipe } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";

/** Shared by main.ts and the end-to-end tests so both run the same app. */
export function setupApp(app: INestApplication): INestApplication {
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableShutdownHooks();

  const doc = new DocumentBuilder()
    .setTitle("Webhook Delivery API")
    .setDescription("Register endpoints, publish events and get signed webhook deliveries with retries and a delivery log.")
    .setVersion("1.0.0")
    .addBearerAuth({ type: "http", scheme: "bearer", description: "Project API key (whk_...)" })
    .build();
  SwaggerModule.setup("docs", app, () => SwaggerModule.createDocument(app, doc));
  return app;
}
