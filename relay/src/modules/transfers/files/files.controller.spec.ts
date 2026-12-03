import { jest } from '@jest/globals';

import {
    UnauthorizedException,
} from '@nestjs/common';

import { randomUUID } from 'node:crypto';

import type { FastifyRequest } from 'fastify';

import { FilesController } from './files.controller';
import { FilesService } from './files.service';
import { SessionsService } from '../sessions/sessions.service';

import type { FileTransfer, TransferSession } from '../domain';

describe('FilesController', () => {
    let controller: FilesController;

    let sessionsService: {
        getSessionByTransferCode: jest.MockedFunction<
            SessionsService['getSessionByTransferCode']
        >;
    };

    let filesService: {
        announceFile: jest.MockedFunction<
            FilesService['announceFile']
        >;

        getAvailableFilesForReceiver: jest.MockedFunction<
            FilesService['getAvailableFilesForReceiver']
        >;
    };

    const sessionId = randomUUID();
    const senderId = randomUUID();
    const receiverId = randomUUID();

    const transferCode = 'ABC234';

    const session: TransferSession = {
        id: sessionId,
        transferCode,
        senderParticipantId: senderId,
        status: 'active',
        createdAt: new Date(),
        updatedAt: new Date(),
    };

    const file: FileTransfer = {
        id: randomUUID(),
        sessionId,
        senderId,
        name: 'report.pdf',
        size: 1024,
        mimeType: 'application/pdf',
        uploadStatus: 'available',
        createdAt: new Date(),
        updatedAt: new Date(),
    };

    function createRequest(
        participantId?: string,
    ): FastifyRequest {
        return {
            headers: {
                authorization: participantId
                    ? `Bearer ${participantId}`
                    : undefined,
            },
        } as unknown as FastifyRequest;
    }

    beforeEach(() => {
        sessionsService = {
            getSessionByTransferCode: jest.fn<
                SessionsService['getSessionByTransferCode']
            >(),
        };

        filesService = {
            announceFile: jest.fn<
                FilesService['announceFile']
            >(),

            getAvailableFilesForReceiver: jest.fn<
                FilesService['getAvailableFilesForReceiver']
            >(),
        };

        controller = new FilesController(
            sessionsService as unknown as SessionsService,
            filesService as unknown as FilesService,
        );

        sessionsService.getSessionByTransferCode.mockResolvedValue(
            session,
        );
    });

    describe('announceFile', () => {
        it('allows the sender to announce a file', async () => {
            filesService.announceFile.mockResolvedValue(file);

            const result = await controller.announceFile(
                transferCode,
                {
                    name: 'report.pdf',
                    size: 1024,
                    mimeType: 'application/pdf',
                },
                createRequest(senderId),
            );

            expect(
                sessionsService.getSessionByTransferCode,
            ).toHaveBeenCalledWith(transferCode);

            expect(filesService.announceFile).toHaveBeenCalledWith(
                sessionId,
                senderId,
                {
                    name: 'report.pdf',
                    size: 1024,
                    mimeType: 'application/pdf',
                },
            );

            expect(result).toEqual({
                fileId: file.id,
                name: file.name,
                size: file.size,
                mimeType: file.mimeType,
                uploadStatus: file.uploadStatus,
            });
        });

        it('rejects requests without a bearer token', async () => {
            await expect(
                controller.announceFile(
                    transferCode,
                    {
                        name: 'report.pdf',
                        size: 1024,
                        mimeType: 'application/pdf',
                    },
                    createRequest(),
                ),
            ).rejects.toThrow(UnauthorizedException);

            expect(
                filesService.announceFile,
            ).not.toHaveBeenCalled();
        });
    });

    describe('getAvailableFiles', () => {
        it('returns available files for a receiver', async () => {
            filesService.getAvailableFilesForReceiver.mockResolvedValue([
                file,
            ]);

            const result = await controller.getAvailableFiles(
                transferCode,
                createRequest(receiverId),
            );

            expect(
                sessionsService.getSessionByTransferCode,
            ).toHaveBeenCalledWith(transferCode);

            expect(
                filesService.getAvailableFilesForReceiver,
            ).toHaveBeenCalledWith(sessionId, receiverId);

            expect(result).toEqual([
                {
                    fileId: file.id,
                    name: file.name,
                    size: file.size,
                    mimeType: file.mimeType,
                    uploadStatus: 'available',
                },
            ]);
        });

        it('returns an empty array when no files are available', async () => {
            filesService.getAvailableFilesForReceiver.mockResolvedValue([]);

            const result = await controller.getAvailableFiles(
                transferCode,
                createRequest(receiverId),
            );

            expect(result).toEqual([]);
        });

        it('rejects requests without a bearer token', async () => {
            await expect(
                controller.getAvailableFiles(
                    transferCode,
                    createRequest(),
                ),
            ).rejects.toThrow(UnauthorizedException);

            expect(
                filesService.getAvailableFilesForReceiver,
            ).not.toHaveBeenCalled();
        });

        it('does not expose internal session or sender IDs', async () => {
            filesService.getAvailableFilesForReceiver.mockResolvedValue([
                file,
            ]);

            const result = await controller.getAvailableFiles(
                transferCode,
                createRequest(receiverId),
            );

            expect(result[0]).not.toHaveProperty('sessionId');
            expect(result[0]).not.toHaveProperty('senderId');
            expect(result[0]).not.toHaveProperty('id');
        });
    });
});
