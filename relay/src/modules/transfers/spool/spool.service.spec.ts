
import { jest } from '@jest/globals';

import {
    BadRequestException,
    InternalServerErrorException,
    NotFoundException,
    ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finished } from 'node:stream/promises';

import { SpoolService } from './spool.service';

import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

describe('SpoolService', () => {
    let service: SpoolService;
    let spoolDirectory: string;

    beforeEach(async () => {
        spoolDirectory = await mkdtemp(join(tmpdir(), 'blinkshare-spool-'));

        const configService = {
            get: jest.fn((key: string) => {
                if (key === 'SPOOL_DIR') {
                    return spoolDirectory;
                }

                return undefined;
            }),
        } as unknown as ConfigService;

        service = new SpoolService(configService);

        await service.onModuleInit();
    });

    afterEach(async () => {
        await rm(spoolDirectory, { recursive: true, force: true });
    });

    async function writeFileToSpool(
        fileId: string,
        content: Buffer,
    ): Promise<void> {
        service.reserve(fileId, content.length);

        const writeStream = service.createWriteStream(fileId);
        const completion = finished(writeStream);

        writeStream.end(content);

        await completion;
    }

    async function readSpoolFile(fileId: string): Promise<Buffer> {
        const chunks: Buffer[] = [];

        for await (const chunk of service.createReadStream(fileId)) {
            chunks.push(Buffer.from(chunk));
        }

        return Buffer.concat(chunks);
    }

    it('should be defined', () => {
        expect(service).toBeDefined();
    });

    describe('createWriteStream', () => {
        it('should create a partial spool file and write its contents', async () => {
            const fileId = randomUUID();
            const content = Buffer.from('Hello BlinkShare');

            await writeFileToSpool(fileId, content);

            const partialPath = join(spoolDirectory, `${fileId}.part`);
            const storedContent = await readFile(partialPath);

            expect(storedContent).toEqual(content);
        });

        it('should reject overwriting an existing partial file', async () => {
            const fileId = randomUUID();

            await writeFileToSpool(fileId, Buffer.from('first'));

            const secondWrite = service.createWriteStream(fileId);

            await expect(finished(secondWrite)).rejects.toThrow();
        });
    });

    describe('finalize', () => {
        it('should rename a partial file into a completed spool file', async () => {
            const fileId = randomUUID();
            const content = Buffer.from('Completed upload');

            await writeFileToSpool(fileId, content);
            await service.finalize(fileId);

            const storedContent = await readFile(
                join(spoolDirectory, `${fileId}.blob`),
            );

            expect(storedContent).toEqual(content);
        });

        it('should reject finalizing a nonexistent partial file', async () => {
            const fileId = randomUUID();

            await expect(service.finalize(fileId)).rejects.toThrow(
                InternalServerErrorException,
            );
        });
    });

    describe('createReadStream', () => {
        it('should read a finalized spool file', async () => {
            const fileId = randomUUID();
            const content = Buffer.from('Readable content');

            await writeFileToSpool(fileId, content);
            await service.finalize(fileId);

            const result = await readSpoolFile(fileId);

            expect(result).toEqual(content);
        });

        it('should allow multiple independent readers', async () => {
            const fileId = randomUUID();
            const content = Buffer.from('Multiple receivers');

            await writeFileToSpool(fileId, content);
            await service.finalize(fileId);

            const [receiverOne, receiverTwo] = await Promise.all([
                readSpoolFile(fileId),
                readSpoolFile(fileId),
            ]);

            expect(receiverOne).toEqual(content);
            expect(receiverTwo).toEqual(content);
        });
    });

    describe('getSize', () => {
        it('should return the size of a finalized spool file', async () => {
            const fileId = randomUUID();
            const content = Buffer.from('BlinkShare');

            await writeFileToSpool(fileId, content);
            await service.finalize(fileId);

            await expect(service.getSize(fileId)).resolves.toBe(
                content.length,
            );
        });

        it('should throw when the completed spool file does not exist', async () => {
            const fileId = randomUUID();

            await expect(service.getSize(fileId)).rejects.toThrow(
                NotFoundException,
            );
        });
    });

    describe('delete', () => {
        it('should delete partial and completed spool files', async () => {
            const partialFileId = randomUUID();
            const completedFileId = randomUUID();

            await writeFileToSpool(
                partialFileId,
                Buffer.from('partial'),
            );

            await writeFileToSpool(
                completedFileId,
                Buffer.from('completed'),
            );

            await service.finalize(completedFileId);

            await service.delete(partialFileId);
            await service.delete(completedFileId);

            await expect(service.getSize(completedFileId)).rejects.toThrow(
                NotFoundException,
            );
        });

        it('should not throw when deleting nonexistent files', async () => {
            const fileId = randomUUID();

            await expect(service.delete(fileId)).resolves.toBeUndefined();
        });
    });

    describe('file ID validation', () => {
        it('should reject an invalid file ID when creating a write stream', () => {
            expect(() => service.createWriteStream('../outside'))
                .toThrow(BadRequestException);
        });

        it('should reject an invalid file ID when creating a read stream', () => {
            expect(() => service.createReadStream('../outside'))
                .toThrow(BadRequestException);
        });

        it('should reject an invalid file ID when finalizing', async () => {
            await expect(service.finalize('../outside'))
                .rejects.toThrow(BadRequestException);
        });

        it('should reject an invalid file ID when deleting', async () => {
            await expect(service.delete('../outside'))
                .rejects.toThrow(BadRequestException);
        });

        it('should reject an invalid file ID when getting size', async () => {
            await expect(service.getSize('../outside'))
                .rejects.toThrow(BadRequestException);
        });
    });

    describe('startup recovery', () => {
        it('should remove leftover partial and completed spool files', async () => {
            const partialFileId = randomUUID();
            const completedFileId = randomUUID();

            await writeFileToSpool(
                partialFileId,
                Buffer.from('unfinished upload'),
            );

            await writeFileToSpool(
                completedFileId,
                Buffer.from('completed upload'),
            );

            await service.finalize(completedFileId);

            // Simulate a new relay process starting with the same spool directory.
            const configService = {
                get: jest.fn((key: string) => {
                    if (key === 'SPOOL_DIR') {
                        return spoolDirectory;
                    }

                    return undefined;
                }),
            } as unknown as ConfigService;

            const restartedService = new SpoolService(configService);

            await restartedService.onModuleInit();

            await expect(
                readFile(join(spoolDirectory, `${partialFileId}.part`)),
            ).rejects.toThrow();

            await expect(
                readFile(join(spoolDirectory, `${completedFileId}.blob`)),
            ).rejects.toThrow();
        });

        it('should leave unrelated files untouched', async () => {
            const unrelatedFilePath = join(spoolDirectory, 'notes.txt');

            await writeFile(unrelatedFilePath, 'Keep this file');

            const configService = {
                get: jest.fn((key: string) => {
                    if (key === 'SPOOL_DIR') {
                        return spoolDirectory;
                    }

                    return undefined;
                }),
            } as unknown as ConfigService;

            const restartedService = new SpoolService(configService);

            await restartedService.onModuleInit();

            await expect(readFile(unrelatedFilePath, 'utf8')).resolves.toBe(
                'Keep this file',
            );
        });
    });

    describe('reservations', () => {
        it('should reserve capacity for a file', () => {
            const fileId = randomUUID();

            service.reserve(fileId, 100);

            expect(service.getReservedBytes()).toBe(100);
        });

        it('should release reserved capacity', () => {
            const fileId = randomUUID();

            service.reserve(fileId, 100);
            service.releaseReservation(fileId);

            expect(service.getReservedBytes()).toBe(0);
        });

        it('should reject duplicate reservations', () => {
            const fileId = randomUUID();

            service.reserve(fileId, 100);

            expect(() => service.reserve(fileId, 100))
                .toThrow(ConflictException);
        });

        it('should reject invalid file sizes', () => {
            const fileId = randomUUID();

            expect(() => service.reserve(fileId, 0))
                .toThrow(BadRequestException);

            expect(() => service.reserve(fileId, -100))
                .toThrow(BadRequestException);

            expect(() => service.reserve(fileId, 1.5))
                .toThrow(BadRequestException);
        });

        it('should not release capacity when no reservation exists', () => {
            service.releaseReservation(randomUUID());

            expect(service.getReservedBytes()).toBe(0);
        });
    });
    
    describe('createUploadLimiter', () => {
        it('should allow exactly the reserved number of bytes', async () => {
            const fileId = randomUUID();
            const content = Buffer.from('BlinkShare');

            service.reserve(fileId, content.length);

            const limiter = service.createUploadLimiter(fileId);
            const writeStream = service.createWriteStream(fileId);

            await pipeline(
                Readable.from([content]),
                limiter,
                writeStream,
            );

            const storedContent = await readFile(
                join(spoolDirectory, `${fileId}.part`),
            );

            expect(storedContent).toEqual(content);
        });

        it('should reject data exceeding the reserved size', async () => {
            const fileId = randomUUID();

            service.reserve(fileId, 5);

            const limiter = service.createUploadLimiter(fileId);
            const writeStream = service.createWriteStream(fileId);

            await expect(
                pipeline(
                    Readable.from([Buffer.from('123456')]),
                    limiter,
                    writeStream,
                ),
            ).rejects.toThrow(BadRequestException);
        });

        it('should reject data smaller than the reserved size', async () => {
            const fileId = randomUUID();

            service.reserve(fileId, 10);

            const limiter = service.createUploadLimiter(fileId);
            const writeStream = service.createWriteStream(fileId);

            await expect(
                pipeline(
                    Readable.from([Buffer.from('12345')]),
                    limiter,
                    writeStream,
                ),
            ).rejects.toThrow(BadRequestException);
        });

        it('should reject creating a limiter without a reservation', () => {
            expect(() => service.createUploadLimiter(randomUUID()))
                .toThrow(ConflictException);
        });
    });
});
