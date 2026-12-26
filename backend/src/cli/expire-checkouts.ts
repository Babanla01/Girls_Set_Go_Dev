/**
 * expire-checkouts.ts
 * ---------------------------------------------------------------------------
 * Command-line tool that settles shop checkouts nobody finished: it releases the stock held for them, and first
 * asks the payment provider whether any was secretly paid (which also repairs a payment message that never arrived).
 *
 *   npm run shop:expire-checkouts                keep running, checking every minute
 *   npm run shop:expire-checkouts -- --once      do one round, then stop
 *
 * On the server, keep it running as a service next to the API (like the email sender), so it restarts if it stops.
 * Press Ctrl+C to stop it: it finishes the checkout it is working on first.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';

const WAIT_MS = 60_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const once = process.argv.includes('--once');
  let app: INestApplicationContext | undefined;
  let stopping = false;

  const stop = () => {
    if (!stopping) console.log('\nStopping after the current checkout...');
    stopping = true;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  try {
    const { AppModule } = await import('../app.module');
    const { CheckoutService } = await import('../web/shop/checkout/checkout.service');

    app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
    const checkouts = app.get(CheckoutService);
    console.log(once ? '\nSettling unfinished checkouts...' : '\nCheckout expiry running. Press Ctrl+C to stop.');

    do {
      const result = await checkouts.expireStale();
      if (result.checked > 0) {
        console.log(`${new Date().toISOString()}  checked ${result.checked}, expired ${result.expired}, found paid ${result.paid}, errors ${result.errors}`);
      }
      if (once) break;
      if (!stopping) await sleep(WAIT_MS);
    } while (!stopping);

    console.log('Done.\n');
  } catch (error) {
    console.error(`\nThe checkout expiry job failed: ${(error as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    await app?.close();
  }
}

void main();