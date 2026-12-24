/**
 * main.ts
 * ---------------------------------------------------------------------------
 * The entry point: creates the app and starts listening for requests.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';

import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import type { Env } from './config/env.validation';

async function bootstrap(): Promise<void> {
  // bufferLogs keeps early messages until the structured logger is ready.
  // rawBody keeps an untouched copy of each JSON request's bytes next to the parsed one: the payment
  // webhook needs it to check the provider's signature. Nothing else changes for any other route.
  const app = await NestFactory.create(AppModule, { bufferLogs: true, rawBody: true });
  app.useLogger(app.get(Logger));

  configureApp(app);

  const config = app.get(ConfigService<Env, true>);
  const port = config.get('PORT', { infer: true });

  await app.listen(port);
  app.get(Logger).log(`API running on port ${port} (GET /api/health)`);
}

void bootstrap();