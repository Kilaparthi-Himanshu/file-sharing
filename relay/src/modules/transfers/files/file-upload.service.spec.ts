import { jest } from '@jest/globals';

import { Readable, Transform, Writable } from 'node:stream';

import type { FileTransfer } from '../domain';

import { FilesService } from './files.service';
import { SpoolService } from '../spool/spool.service';
import { FileUploadService } from './file-upload.service';

describe('FileUploadService', () => {
    let service: FileUploadService;

    let filesService: {
        startUpload: ReturnType<typeof jest.fn>;
        completeUpload: ReturnType<typeof jest.fn>;
        failUpload: ReturnType<typeof jest.fn>;
    };

    let spoolService: {
        createUploadLimiter: ReturnType<typeof jest.fn>;
        createWriteStream: ReturnType<typeof jest.fn>;
        finalize: ReturnType<typeof jest.fn>;
        delete: ReturnType<typeof jest.fn>;
    };

    const file: FileTransfer = {
        id: 'file-id',
        sessionId: 'session-id',
        senderId: 'sender-id',
        name: 'test.txt',
        size: 4,
        mimeType: 'text/plain',
        uploadStatus: 'available',
        createdAt: new Date(),
        updatedAt: new Date(),
        uploadedAt: new Date(),
    };

    beforeEach(() => {
        filesService = {
            startUpload: jest.fn(async () => file),
            completeUpload: jest.fn(async () => file),
            failUpload: jest.fn(async () => ({
                ...file,
                uploadStatus: 'failed',
            })),
        };

        spoolService = {
            createUploadLimiter: jest.fn(
                () => new Transform({
                    transform(chunk, _encoding, callback) {
                        callback(null, chunk);
                    },
                }),
            ),

            createWriteStream: jest.fn(
                () => new Writable({
                    write(_chunk, _encoding, callback) {
                        callback();
                    },
                }),
            ),

            finalize: jest.fn(async () => undefined),
            delete: jest.fn(async () => undefined),
        };

        service = new FileUploadService(
            filesService as unknown as FilesService,
            spoolService as unknown as SpoolService,
        );
    });

    it('should upload a file and make it available', async () => {
        const source = Readable.from([
            Buffer.from('test'),
        ]);

        const result = await service.upload(
            'file-id',
            'sender-id',
            source,
        );

        expect(filesService.startUpload).toHaveBeenCalledWith(
            'file-id',
            'sender-id',
        );

        expect(spoolService.createUploadLimiter).toHaveBeenCalledWith(
            'file-id',
        );

        expect(spoolService.createWriteStream).toHaveBeenCalledWith(
            'file-id',
        );

        expect(spoolService.finalize).toHaveBeenCalledWith('file-id');

        expect(filesService.completeUpload).toHaveBeenCalledWith(
            'file-id',
            'sender-id',
        );

        expect(filesService.failUpload).not.toHaveBeenCalled();
        expect(spoolService.delete).not.toHaveBeenCalled();

        expect(result.uploadStatus).toBe('available');
    });

    it('should clean up and fail the upload when streaming fails', async () => {
        spoolService.createUploadLimiter.mockImplementation(
            () => new Transform({
                transform(_chunk, _encoding, callback) {
                    callback(new Error('Upload stream failed'));
                },
            }),
        );

        const source = Readable.from([
            Buffer.from('test'),
        ]);

        await expect(
            service.upload('file-id', 'sender-id', source),
        ).rejects.toThrow('Upload stream failed');

        expect(spoolService.delete).toHaveBeenCalledWith('file-id');

        expect(filesService.failUpload).toHaveBeenCalledWith(
            'file-id',
            'sender-id',
        );

        expect(filesService.completeUpload).not.toHaveBeenCalled();
    });

    it('should not finalize a file when streaming fails', async () => {
        spoolService.createUploadLimiter.mockImplementation(
            () => new Transform({
                transform(_chunk, _encoding, callback) {
                    callback(new Error('Stream interrupted'));
                },
            }),
        );

        await expect(
            service.upload(
                'file-id',
                'sender-id',
                Readable.from([Buffer.from('test')]),
            ),
        ).rejects.toThrow('Stream interrupted');

        expect(spoolService.finalize).not.toHaveBeenCalled();
    });
});
