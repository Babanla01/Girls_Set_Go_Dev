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
