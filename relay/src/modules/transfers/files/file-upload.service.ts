import { Injectable } from '@nestjs/common';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { FilesService } from './files.service';
import { SpoolService } from '../spool/spool.service';

@Injectable()
export class FileUploadService {
    constructor(
        private readonly filesService: FilesService,
        private readonly spoolService: SpoolService,
    ) {}

    async upload( fileId: string, senderParticipantId: string, source: Readable, onProgress?: (bytesTransferred: number) => Promise<void>) {
        // Verify authorization and transition announced -> uploading.
        await this.filesService.startUpload(fileId, senderParticipantId);

        try {
            let bytesTransferred = 0;
            let lastReportedBytes = 0;

            const PROGRESS_INTERVAL = 1024 * 1024; // 1 MiB

            const progressStream = new Transform({
                transform(chunk, _encoding, callback) {
                    bytesTransferred += chunk.length;

                    if (
                        !onProgress ||
                        bytesTransferred - lastReportedBytes < PROGRESS_INTERVAL
                    ) {
                        callback(null, chunk);
                        return;
                    }

                    lastReportedBytes = bytesTransferred;

                    onProgress(bytesTransferred)
                        .then(() => callback(null, chunk))
                        .catch((error) =>
                            callback(
                                error instanceof Error
                                    ? error
                                    : new Error(String(error)),
                            ),
                        );
                },

                flush(callback) {
                    if (!onProgress || bytesTransferred === lastReportedBytes) {
                        callback();
                        return;
                    }

                    lastReportedBytes = bytesTransferred;

                    onProgress(bytesTransferred)
                        .then(() => callback())
                        .catch((error) =>
                            callback(
                                error instanceof Error
                                    ? error
                                    : new Error(String(error)),
                            ),
                        );
                },
            });

            // Stream request -> size limiter -> progress tracker -> disk.
            await pipeline(
                source,
                this.spoolService.createUploadLimiter(fileId),
                progressStream,
                this.spoolService.createWriteStream(fileId),
            );

            // Atomically rename .part -> .blob.
            await this.spoolService.finalize(fileId);

            // Make the file visible to receivers.
            return await this.filesService.completeUpload(
                fileId,
                senderParticipantId,
            );
        } catch (error) {
            // Remove partial/completed data and release reserved capacity.
            await this.spoolService.delete(fileId).catch(() => undefined);

            // Mark the upload as failed.
            await this.filesService
                .failUpload(fileId, senderParticipantId)
                .catch(() => undefined);

            throw error;
        }
    }
}
