import {
    BadRequestException,
    ConflictException,
    HttpException,
    HttpStatus,
    Injectable,
    InternalServerErrorException,
    NotFoundException,
    PayloadTooLargeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { ReadStream, WriteStream } from 'node:fs';
import {
    DEFAULT_SPOOL_DIRECTORY,
    DEFAULT_MAX_FILE_SIZE_BYTES,
    DEFAULT_MAX_SPOOL_SIZE_BYTES,
    MAX_FILE_SIZE_BYTES,
    MAX_SPOOL_SIZE_BYTES,
    SPOOL_DIRECTORY,
    SPOOL_COMPLETED_EXTENSION,
    SPOOL_PARTIAL_EXTENSION,
} from './spool.constants';
import { Transform } from 'node:stream';

@Injectable()
export class SpoolService {
    private readonly spoolDirectory: string;
    private readonly maxFileSizeBytes: number;
    private readonly maxSpoolSizeBytes: number;

    // fileId -> reserved bytes
    private readonly reservations = new Map<string, number>();

    constructor(private readonly configService: ConfigService) {
        const configureDirectory = this.configService.get<string>('SPOOL_DIR');

        this.spoolDirectory = resolve(
            configureDirectory ?? DEFAULT_SPOOL_DIRECTORY,
        );

        this.maxFileSizeBytes =
            this.configService.get<number>(MAX_FILE_SIZE_BYTES) ??
            DEFAULT_MAX_FILE_SIZE_BYTES;

        this.maxSpoolSizeBytes =
            this.configService.get<number>(MAX_SPOOL_SIZE_BYTES) ??
            DEFAULT_MAX_SPOOL_SIZE_BYTES;
    }

    async onModuleInit(): Promise<void> {
        await mkdir(this.spoolDirectory, { recursive: true });

        await this.recoverSpoolDirectory();
    }

    private getPartialPath(fileId: string): string {
        return join(
            this.spoolDirectory,
            `${fileId}${SPOOL_PARTIAL_EXTENSION}`,
        );
    }

    private getCompletedPath(fileId: string): string {
        return join(
            this.spoolDirectory,
            `${fileId}${SPOOL_COMPLETED_EXTENSION}`,
        );
    }

    createWriteStream(fileId: string): WriteStream {
        this.validateFileId(fileId);

        if (!this.reservations.has(fileId)) {
            throw new ConflictException('Spool capacity must be reserved before creating a write stream');
        }

        return createWriteStream(this.getPartialPath(fileId), {
            flags: 'wx',
            highWaterMark: 64 * 1024,
        });
    }

    createReadStream(fileId: string): ReadStream {
        this.validateFileId(fileId);

        return createReadStream(this.getCompletedPath(fileId), {
            highWaterMark: 64 * 1024,
        });
    }

    async finalize(fileId: string): Promise<void> {
        this.validateFileId(fileId);

        try {
            await rename(
                this.getPartialPath(fileId),
                this.getCompletedPath(fileId),
            );
        } catch {
            throw new InternalServerErrorException(
                'Unable to finalize spool file',
            );
        }
    }

    async delete(fileId: string): Promise<void> {
        this.validateFileId(fileId);

        await Promise.all([
            rm(this.getPartialPath(fileId), { force: true }),
            rm(this.getCompletedPath(fileId), { force: true }),
        ]);

        this.releaseReservation(fileId);
    }

    async getSize(fileId: string): Promise<number> {
        this.validateFileId(fileId);

        try {
            const fileStats = await stat(this.getCompletedPath(fileId));
            
            return fileStats.size;
        } catch {
            throw new NotFoundException('Spool file not found');
        }
    }

    private validateFileId(fileId: string): void {
        const uuidPattern =
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

        if (!uuidPattern.test(fileId)) {
            throw new BadRequestException('Invalid spool file ID');
        }
    }

    private async recoverSpoolDirectory(): Promise<void> {
        const entries = await readdir(this.spoolDirectory, {
            withFileTypes: true,
        });

        await Promise.all(
            entries
                .filter(
                    (entry) =>
                        entry.isFile() &&
                        (entry.name.endsWith(SPOOL_PARTIAL_EXTENSION) ||
                            entry.name.endsWith(SPOOL_COMPLETED_EXTENSION)),
                )
                .map((entry) =>
                    rm(join(this.spoolDirectory, entry.name), { force: true }),
                ),
        );
    }
    
    reserve(fileId: string, expectedSize: number): void {
        this.validateFileId(fileId);

        if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0) {
            throw new BadRequestException('Invalid file size');
        }

        if (expectedSize > this.maxFileSizeBytes) {
            throw new PayloadTooLargeException('File exceeds the maximum allowed size');
        }

        if (this.reservations.has(fileId)) {
            throw new ConflictException('Spool capacity already reserved for this file');
        }

        const reservedBytes = this.getReservedBytes();

        if (reservedBytes + expectedSize > this.maxSpoolSizeBytes) {
            throw new HttpException(
                'Insufficient spool capacity',
                HttpStatus.INSUFFICIENT_STORAGE,
            );
        }

        this.reservations.set(fileId, expectedSize);
    }

    releaseReservation(fileId: string): void {
        this.validateFileId(fileId);

        this.reservations.delete(fileId);
    }

    getReservedBytes(): number {
        let total = 0;

        for (const size of this.reservations.values()) {
            total += size;
        }

        return total;
    }

    createUploadLimiter(fileId: string): Transform {
        this.validateFileId(fileId);

        const expectedSize = this.reservations.get(fileId);

        if (expectedSize === undefined) {
            throw new ConflictException('Spool capacity must be reserved before uploading');
        }

        let bytesReceived = 0;

        return new Transform({
            transform(chunk: Buffer, _encoding, callback) {
                bytesReceived += chunk.length;

                if (bytesReceived > expectedSize) {
                    callback(
                        new BadRequestException('Uploaded data exceeds the announced file size'),
                    );
                    return;
                }

                callback(null, chunk);
            },

            flush(callback) {
                if (bytesReceived !== expectedSize) {
                    callback(
                        new BadRequestException('Uploaded data does not match the announced file size'),
                    );
                    return;
                }

                callback();
            },
        });
    }
}
