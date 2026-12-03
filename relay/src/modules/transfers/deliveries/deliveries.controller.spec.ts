import { jest } from '@jest/globals';

import type {
    FileDelivery,
    FileTransfer,
    TransferSession,
} from '../domain';

import { UnauthorizedException } from '@nestjs/common';

import { randomUUID } from 'node:crypto';

import type { FastifyRequest } from 'fastify';

import { DeliveriesController } from './deliveries.controller';
import { DeliveriesService } from './deliveries.service';
import { SessionsService } from '../sessions/sessions.service';
import { FilesService } from '../files/files.service';

describe('DeliveriesController', () => {
    let controller: DeliveriesController;

    let sessionsService: {
        getSessionByTransferCode: jest.MockedFunction<
            SessionsService['getSessionByTransferCode']
        >;
    };

    let filesService: {
        getFile: jest.MockedFunction<
            FilesService['getFile']
        >;
    };

    let deliveriesService: {
        createDelivery: jest.MockedFunction<
            DeliveriesService['createDelivery']
        >;
    };

    const sessionId = randomUUID();
    const receiverId = randomUUID();
    const fileId = randomUUID();

    const transferCode = 'ABC234';

    const session: TransferSession = {
        id: sessionId,
        transferCode,
        senderParticipantId: randomUUID(),
        status: 'active',
        createdAt: new Date(),
        updatedAt: new Date(),
    };

    const file: FileTransfer = {
        id: fileId,
        sessionId,
        senderId: session.senderParticipantId,
        name: 'report.pdf',
        size: 1024,
        mimeType: 'application/pdf',
        uploadStatus: 'available',
        createdAt: new Date(),
        updatedAt: new Date(),
    };

    const delivery: FileDelivery = {
        id: randomUUID(),
        fileId,
        sessionId,
        senderId: randomUUID(),
        receiverId,
        status: 'pending',
        bytesSent: 0,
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
            >().mockResolvedValue(session),
        };

        filesService = {
            getFile: jest.fn<
                FilesService['getFile']
            >().mockResolvedValue(file),
        };

        deliveriesService = {
            createDelivery: jest.fn<
                DeliveriesService['createDelivery']
            >().mockResolvedValue(delivery),
        };

        controller = new DeliveriesController(
            sessionsService as unknown as SessionsService,
            filesService as unknown as FilesService,
            deliveriesService as unknown as DeliveriesService,
        );
    });

    it('creates a delivery for an authorized receiver', async () => {
        const result = await controller.createDelivery(
            transferCode,
            fileId,
            createRequest(receiverId),
        );

        expect(
            sessionsService.getSessionByTransferCode,
        ).toHaveBeenCalledWith(transferCode);

        expect(filesService.getFile).toHaveBeenCalledWith(fileId);

        expect(
            deliveriesService.createDelivery,
        ).toHaveBeenCalledWith(fileId, receiverId);

        expect(result).toEqual({
            deliveryId: delivery.id,
            status: 'pending',
            bytesSent: 0,
        });
    });

    it('rejects requests without a bearer token', async () => {
        await expect(
            controller.createDelivery(
                transferCode,
                fileId,
                createRequest(),
            ),
        ).rejects.toThrow(UnauthorizedException);

        expect(
            deliveriesService.createDelivery,
        ).not.toHaveBeenCalled();
    });

    it('rejects a file belonging to another transfer', async () => {
        filesService.getFile.mockResolvedValue({
            ...file,
            sessionId: randomUUID(),
        });

        await expect(
            controller.createDelivery(
                transferCode,
                fileId,
                createRequest(receiverId),
            ),
        ).rejects.toThrow(UnauthorizedException);

        expect(
            deliveriesService.createDelivery,
        ).not.toHaveBeenCalled();
    });

    it('does not expose internal participant or session IDs', async () => {
        const result = await controller.createDelivery(
            transferCode,
            fileId,
            createRequest(receiverId),
        );

        expect(result).not.toHaveProperty('sessionId');
        expect(result).not.toHaveProperty('senderId');
        expect(result).not.toHaveProperty('receiverId');
        expect(result).not.toHaveProperty('fileId');
    });
});
