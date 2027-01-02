#!/usr/bin/env bash
# Batch 7A - virus scanning of EVERY upload (students and staff) with ClamAV.
# Run from the repo root. (No database change in this batch.)
set -euo pipefail
cd backend
mkdir -p src/common/upload-scan

# ============================================================================
cat > src/common/upload-scan/eicar.ts <<'EOF'
/**
 * eicar.ts
 * ---------------------------------------------------------------------------
 * The EICAR test string: a harmless text that every antivirus program agrees to treat as a virus,
 * so scanning can be tested without touching real malware. Saved in a file (for example
 * eicar.txt) and uploaded, it must be REFUSED once scanning is on. It is used by the setup check
 * (`npm run scan:check`) and by the tests.
 */
export const EICAR_TEST_STRING = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
EOF

# ============================================================================
cat > src/common/upload-scan/scan-messages.ts <<'EOF'
/**
 * scan-messages.ts
 * ---------------------------------------------------------------------------
 * The sentences a person sees when an upload is refused by the virus scan, and a helper that
 * makes a file name safe to show. Pure functions.
 *
 * The virus's NAME is never shown to the person (it goes to the audit log only).
 */

/** A file name that is safe to put in a sentence: no control characters, at most 80 characters. */
export function safeFileName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned === '') return 'This file';
  return cleaned.length > 80 ? `${cleaned.slice(0, 79)}\u2026` : cleaned;
}

/** Shown (with a 422) when the scan finds a virus. */
export function infectedMessage(fileName: string): string {
  return `\u201c${safeFileName(fileName)}\u201d could not be accepted because it may contain a virus. Please check your device and send a clean copy.`;
}

/** Shown (with a 503) when the scanner cannot be reached and scanning is required. */
export const SCAN_UNAVAILABLE_MESSAGE =
  "We couldn't check your file for viruses right now, so it was not uploaded. Please try again in a few minutes.";

/** The lower-case extension of a file name (".pdf"), or "" - used in the audit entry instead of the name. */
export function extensionOf(name: string): string {
  const match = /\.[A-Za-z0-9]{1,10}$/.exec(name.trim());
  return match ? match[0].toLowerCase() : '';
}
EOF

# ============================================================================
cat > src/common/upload-scan/clamd-client.ts <<'EOF'
/**
 * clamd-client.ts
 * ---------------------------------------------------------------------------
 * A small client for ClamAV's "clamd" scanner, written with Node's built-in networking (no extra
 * package). It uses clamd's INSTREAM command:
 *
 *    client:  zINSTREAM\0
 *    client:  [4-byte length][data] ... [4-byte length][data]   (the file, in chunks)
 *    client:  [0,0,0,0]                                         (end of file)
 *    clamd:   stream: OK\0                    -> clean
 *             stream: <Virus.Name> FOUND\0    -> infected
 *             ... ERROR\0                     -> a problem (for example the file is larger than
 *                                                clamd's StreamMaxLength, or the scanner is busy)
 *
 * Files are sent in 64 KB pieces and the socket's back-pressure is respected, so even a large video
 * read from disk is streamed without being loaded into memory.
 *
 * Everything that is not a clear "OK" or "FOUND" is reported as ERROR, never as clean: a scanner
 * problem must never look like a clean file.
 */
import { createReadStream } from 'node:fs';
import { createConnection, Socket } from 'node:net';

export type ClamdVerdict =
  | { kind: 'CLEAN' }
  | { kind: 'INFECTED'; signature: string }
  | { kind: 'ERROR'; reason: string };

export interface ClamdOptions {
  host: string;
  port: number;
  /** The whole scan (connect, send, answer) must finish within this many milliseconds. */
  timeoutMs: number;
}

export type ChunkSource = AsyncIterable<Buffer | Uint8Array>;

const CHUNK_BYTES = 64 * 1024;

/** Reads clamd's answer ("stream: OK", "stream: Eicar-Test-Signature FOUND", "... ERROR"). */
export function parseClamdReply(raw: string): ClamdVerdict {
  const reply = raw.replace(/\0/g, '').trim();
  if (/^stream:\s*OK$/i.test(reply)) return { kind: 'CLEAN' };

  const found = /^stream:\s*(.+?)\s+FOUND$/i.exec(reply);
  if (found) return { kind: 'INFECTED', signature: found[1].slice(0, 100) };

  if (/ERROR$/i.test(reply)) return { kind: 'ERROR', reason: reply.slice(0, 200) };
  return { kind: 'ERROR', reason: `unexpected reply from the scanner: ${reply.slice(0, 120) || '(empty)'}` };
}

/** A buffer cut into 64 KB pieces. */
export async function* chunksOfBuffer(buffer: Buffer): AsyncGenerator<Buffer> {
  for (let start = 0; start < buffer.length; start += CHUNK_BYTES) yield buffer.subarray(start, start + CHUNK_BYTES);
}

/**
 * A file on disk read in 64 KB pieces.
 *
 * The file is opened only when the first piece is asked for, and ALWAYS closed afterwards - also when
 * the scan stops early (the scanner is down, too slow, or answers before the end). Opening it eagerly
 * would leave a stream nobody reads or closes, which could crash the server with an unhandled error
 * once the caller deletes the temporary file.
 */
export async function* chunksOfFile(path: string): AsyncGenerator<Buffer> {
  const stream = createReadStream(path, { highWaterMark: CHUNK_BYTES });
  try {
    for await (const piece of stream) yield piece as Buffer;
  } finally {
    stream.destroy();
  }
}

/** Sends the chunks to clamd and returns its verdict. Never throws: every problem is an ERROR verdict. */
export function scanWithClamd(chunks: ChunkSource, options: ClamdOptions): Promise<ClamdVerdict> {
  return new Promise<ClamdVerdict>((resolve) => {
    let settled = false;
    let reply = '';
    const socket: Socket = createConnection({ host: options.host, port: options.port });

    const finish = (verdict: ClamdVerdict): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(verdict);
    };
    /** What clamd already said, if anything (it may answer, then close while we are still sending). */
    const saidSoFar = (): ClamdVerdict | null => (reply.replace(/\0/g, '').trim() !== '' ? parseClamdReply(reply) : null);

    const timer = setTimeout(() => finish({ kind: 'ERROR', reason: 'the scanner did not answer in time' }), options.timeoutMs);

    socket.on('error', (error: NodeJS.ErrnoException) =>
      finish(saidSoFar() ?? { kind: 'ERROR', reason: `could not talk to the scanner (${error.code ?? error.message})` }),
    );
    socket.on('data', (data) => {
      reply += data.toString('utf8');
      if (reply.includes('\0')) finish(parseClamdReply(reply));
    });
    socket.on('close', () => finish(saidSoFar() ?? { kind: 'ERROR', reason: 'the scanner closed the connection without an answer' }));

    /** Waits until the socket can take more data (or has closed). */
    const waitForDrain = () =>
      new Promise<void>((done) => {
        const release = () => {
          socket.off('drain', release);
          socket.off('close', release);
          socket.off('error', release);
          done();
        };
        socket.once('drain', release);
        socket.once('close', release);
        socket.once('error', release);
      });

    socket.on('connect', () => {
      void (async () => {
        try {
          socket.write('zINSTREAM\0');
          for await (const piece of chunks) {
            if (settled) return;
            const data = Buffer.from(piece);
            for (let at = 0; at < data.length; at += CHUNK_BYTES) {
              const part = data.subarray(at, at + CHUNK_BYTES);
              const header = Buffer.alloc(4);
              header.writeUInt32BE(part.length, 0);
              if (!socket.write(Buffer.concat([header, part]))) await waitForDrain();
              if (settled) return;
            }
          }
          if (!settled) socket.write(Buffer.alloc(4)); // length 0 = end of the file
        } catch (error) {
          finish({ kind: 'ERROR', reason: `could not send the file to the scanner (${error instanceof Error ? error.message : String(error)})` });
        }
      })();
    });
  });
}

/** Asks clamd whether it is alive ("PING" -> "PONG"). */
export function pingClamd(options: ClamdOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let reply = '';
    const socket = createConnection({ host: options.host, port: options.port });
    const finish = (alive: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(alive);
    };
    const timer = setTimeout(() => finish(false), Math.min(options.timeoutMs, 5000));
    socket.on('error', () => finish(false));
    socket.on('close', () => finish(/PONG/.test(reply)));
    socket.on('connect', () => socket.write('zPING\0'));
    socket.on('data', (data) => {
      reply += data.toString('utf8');
      if (reply.includes('\0')) finish(/PONG/.test(reply));
    });
  });
}
EOF

# ============================================================================
cat > src/common/upload-scan/upload-scanner.service.ts <<'EOF'
/**
 * upload-scanner.service.ts
 * ---------------------------------------------------------------------------
 * Every file anyone uploads - students AND staff - is scanned for viruses by ClamAV BEFORE it is
 * saved or processed. (Staff uploads are scanned too: pictures and videos in the media library.)
 *
 *  Modes (UPLOAD_SCAN_MODE):
 *    off        no scanning. For development only: the app REFUSES TO START in production with this.
 *    optional   scan; if the scanner cannot be reached, let the file through (and log a warning).
 *    required   scan; if the scanner cannot be reached or is too slow, REFUSE the upload (503).
 *               This is the only mode allowed in production, so an unchecked file never gets in
 *               by accident (it "fails closed").
 *
 *  An INFECTED file is always refused (422) with a friendly message, nothing is stored, and an
 *  audit entry records the facts: who, which area (submission / media / video), size, extension,
 *  a fingerprint of the file when known, and the virus name. Never the file's name (it may contain
 *  a student's name) and the virus name is never shown to the person.
 *
 *  Files can be given as a Buffer (small uploads, held in memory) or as a path on disk (large
 *  videos, streamed without loading them into memory).
 */
import { Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../audit/audit.service';
import type { Env } from '../../config/env.validation';
import { chunksOfBuffer, chunksOfFile, ClamdOptions, scanWithClamd } from './clamd-client';
import { extensionOf, infectedMessage, SCAN_UNAVAILABLE_MESSAGE } from './scan-messages';

export type ScanArea = 'submission' | 'media' | 'video';

/** The file to scan: its bytes in memory, or where it is on disk. */
export type ScanSource = { buffer: Buffer; path?: undefined } | { path: string; buffer?: undefined };

/** Facts about the upload, for the audit entry and the message. */
export interface ScanInfo {
  area: ScanArea;
  userId: string;
  role: string;
  fileName: string;
  sizeBytes: number;
  sha256?: string;
  ipAddress?: string;
}

export type ScanVerdict =
  | { outcome: 'SKIPPED' }
  | { outcome: 'CLEAN' }
  | { outcome: 'INFECTED'; signature: string }
  | { outcome: 'UNAVAILABLE'; reason: string };

@Injectable()
export class UploadScannerService {
  private readonly log = new Logger(UploadScannerService.name);

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly audit: AuditService,
  ) {}

  get mode(): 'off' | 'optional' | 'required' {
    return this.config.get('UPLOAD_SCAN_MODE', { infer: true });
  }

  private get clamd(): ClamdOptions {
    return {
      host: this.config.get('CLAMAV_HOST', { infer: true }),
      port: this.config.get('CLAMAV_PORT', { infer: true }),
      timeoutMs: this.config.get('CLAMAV_TIMEOUT_MS', { infer: true }),
    };
  }

  /** Scans one file and says what happened. Does not decide anything. */
  async scan(source: ScanSource): Promise<ScanVerdict> {
    if (this.mode === 'off') return { outcome: 'SKIPPED' };

    const chunks = source.buffer !== undefined ? chunksOfBuffer(source.buffer) : chunksOfFile(source.path!);
    const verdict = await scanWithClamd(chunks, this.clamd);
    switch (verdict.kind) {
      case 'CLEAN':
        return { outcome: 'CLEAN' };
      case 'INFECTED':
        return { outcome: 'INFECTED', signature: verdict.signature };
      default:
        return { outcome: 'UNAVAILABLE', reason: verdict.reason };
    }
  }

  /**
   * Scans one file and throws if it must be refused: 422 when infected, 503 when the scan could not
   * be done and the mode is "required". Returns normally when the file may go on.
   */
  async assertClean(source: ScanSource, info: ScanInfo): Promise<void> {
    if (this.mode === 'off') return;

    const verdict = await this.scan(source);
    if (verdict.outcome === 'INFECTED') {
      await this.recordInfected(info, verdict.signature);
      throw new UnprocessableEntityException(infectedMessage(info.fileName));
    }

    if (verdict.outcome === 'UNAVAILABLE') {
      if (this.mode === 'required') {
        this.log.error(
          `Upload refused: the virus scanner could not check a ${info.area} file (${verdict.reason}). ` +
            "If this only happens for large files, raise ClamAV's StreamMaxLength (and MaxFileSize / MaxScanSize) above the largest allowed upload.",
        );
        throw new ServiceUnavailableException(SCAN_UNAVAILABLE_MESSAGE);
      }
      this.log.warn(`Virus scanner unavailable (${verdict.reason}); a ${info.area} file was accepted UNSCANNED because the mode is "optional".`);
    }
  }

  /** Scans several files one after another; the first infected file refuses the whole upload. */
  async assertAllClean(items: { source: ScanSource; info: ScanInfo }[]): Promise<void> {
    for (const item of items) await this.assertClean(item.source, item.info);
  }

  // ----------------------------------------------------------------- helpers

  private async recordInfected(info: ScanInfo, signature: string): Promise<void> {
    this.log.warn(`Infected ${info.area} upload blocked (${signature}).`);
    try {
      await this.audit.record({
        actorId: info.userId,
        action: 'upload.infected_blocked',
        entityType: 'upload',
        metadata: {
          area: info.area,
          role: info.role,
          signature,
          sizeBytes: info.sizeBytes,
          extension: extensionOf(info.fileName),
          ...(info.sha256 ? { sha256: info.sha256 } : {}),
        },
        ipAddress: info.ipAddress,
      });
    } catch (error) {
      // A problem writing the audit entry must never turn a blocked virus into an accepted file.
      this.log.error(`Could not write the audit entry for a blocked upload: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
EOF

cat > src/common/upload-scan/upload-scan.module.ts <<'EOF'
/**
 * upload-scan.module.ts
 * ---------------------------------------------------------------------------
 * Makes UploadScannerService available everywhere (it is global), so each place that accepts an
 * upload - student submissions, the media library, videos - can inject it without importing a module.
 * It uses the settings (ConfigModule) and the audit log (AuditModule), which are global too.
 */
import { Global, Module } from '@nestjs/common';

import { UploadScannerService } from './upload-scanner.service';

@Global()
@Module({
  providers: [UploadScannerService],
  exports: [UploadScannerService],
})
export class UploadScanModule {}
EOF

# ============================================================================
cat > src/cli/check-upload-scanner.ts <<'EOF'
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
EOF
npm pkg set "scripts.scan:check=npm run build --silent && node dist/cli/check-upload-scanner.js" >/dev/null

echo "New 7A files created. Now replace the seven files shown below the script."