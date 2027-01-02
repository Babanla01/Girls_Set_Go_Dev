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
