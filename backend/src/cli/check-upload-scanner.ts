/**
 * check-upload-scanner.ts
 * ---------------------------------------------------------------------------
 * Command-line tool that checks the virus scanner is set up and really working:
 *
 *   npm run scan:check
 *
 * It (1) asks ClamAV if it is alive, (2) sends a harmless text and expects "clean", and (3) sends the
 * EICAR test string (a safe, standard "fake virus") and expects it to be CAUGHT. Run it after
 * installing ClamAV and after every deployment. It changes nothing.
 */
import 'reflect-metadata';
import { config as loadEnv } from 'dotenv';

import { chunksOfBuffer, pingClamd, scanWithClamd } from '../common/upload-scan/clamd-client';
import { EICAR_TEST_STRING } from '../common/upload-scan/eicar';

async function main(): Promise<void> {
  loadEnv();
  const options = {
    host: process.env.CLAMAV_HOST?.trim() || '127.0.0.1',
    port: Number(process.env.CLAMAV_PORT) || 3310,
    timeoutMs: Number(process.env.CLAMAV_TIMEOUT_MS) || 30_000,
  };
  console.log(`\nChecking the virus scanner at ${options.host}:${options.port} ...\n`);

  const alive = await pingClamd(options);
  console.log(`${alive ? 'OK     ' : 'FAILED '} The scanner answers.`);
  if (!alive) {
    console.error('\nThe scanner is not reachable. Start ClamAV (docker compose up -d clamav), wait a minute for it to load its virus definitions, and check CLAMAV_HOST / CLAMAV_PORT.\n');
    process.exitCode = 1;
    return;
  }

  const clean = await scanWithClamd(chunksOfBuffer(Buffer.from('A harmless file.\n')), options);
  console.log(`${clean.kind === 'CLEAN' ? 'OK     ' : 'FAILED '} A harmless file passes${clean.kind === 'CLEAN' ? '.' : ` (got: ${JSON.stringify(clean)}).`}`);

  const test = await scanWithClamd(chunksOfBuffer(Buffer.from(EICAR_TEST_STRING)), options);
  console.log(`${test.kind === 'INFECTED' ? 'OK     ' : 'FAILED '} The EICAR test virus is caught${test.kind === 'INFECTED' ? '.' : ` (got: ${JSON.stringify(test)}). Its virus definitions may still be loading - wait a minute and try again.`}`);

  const good = clean.kind === 'CLEAN' && test.kind === 'INFECTED';
  console.log(good ? '\nThe virus scanner is working.\n' : '\nThe virus scanner is NOT working correctly.\n');
  if (!good) process.exitCode = 1;
}

void main();
