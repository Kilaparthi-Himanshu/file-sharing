import { jest } from '@jest/globals';

import { Test, TestingModule } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { ConfigService } from '@nestjs/config';

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { TransfersModule } from '../transfers.module';

import { TransfersService } from '../transfers.service';
import { ParticipantsService } from '../participants/participants.service';
import { FilesService } from './files.service';
import { DeliveriesService } from '../deliveries/deliveries.service';
import { SpoolService } from '../spool/spool.service';

import { AddressInfo } from 'node:net';

describe('FileDownloadController', () => {
    let app: NestFastifyApplication;
    let moduleRef: TestingModule;

    let transfersService: TransfersService;
    let participantsService: ParticipantsService;
    let filesService: FilesService;
    let deliveriesService: DeliveriesService;
    let spoolService: SpoolService;

    let spoolDirectory: string;

    let sessionId: string;
    let senderId: string;
    let receiverId: string;
    let fileId: string;

    let baseUrl: string;

    const content = Buffer.from('Hello from BlinkShare Relay!');

    beforeAll(async () => {
        spoolDirectory = await mkdtemp(
            join(tmpdir(), 'blinkshare-download-'),
        );

        const configService = {
            get: (key: string) => {
                if (key === 'SPOOL_DIR') {
                    return spoolDirectory;
                }

                return undefined;
            },
        } as unknown as ConfigService;

        spoolService = new SpoolService(configService);
        await spoolService.onModuleInit();

        moduleRef = await Test.createTestingModule({
            imports: [TransfersModule],
        })
            .overrideProvider(SpoolService)
            .useValue(spoolService)
            .compile();

        app = moduleRef.createNestApplication<NestFastifyApplication>(
            new FastifyAdapter(),
        );

        await app.init();
        await app.getHttpAdapter().getInstance().ready();

        await app.listen(0, '127.0.0.1');

        const address = app.getHttpServer().address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${address.port}`;

        transfersService = moduleRef.get(TransfersService);
        participantsService = moduleRef.get(ParticipantsService);
        filesService = moduleRef.get(FilesService);
        deliveriesService = moduleRef.get(DeliveriesService);
    });

    afterAll(async () => {
        await app.close();

        await rm(spoolDirectory, {
            recursive: true,
            force: true,
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    beforeEach(async () => {
        // Create a fresh transfer and participants for every test.
        const transfer = await transfersService.createTransfer();

        sessionId = transfer.session.id;
        senderId = transfer.senderParticipant.id;

        const receiver =
            await participantsService.createReceiverParticipant(sessionId);

        receiverId = receiver.id;

        // Announce the file. This also reserves spool capacity.
        const file = await filesService.announceFile(
            sessionId,
            senderId,
            {
                name: 'test.txt',
                size: content.length,
                mimeType: 'text/plain',
            },
        );

        fileId = file.id;

        // Write the actual file contents to disk.
        await pipeline(
            Readable.from([content]),
            spoolService.createWriteStream(fileId),
        );

        await spoolService.finalize(fileId);

        // Make the file available to receivers.
        await filesService.startUpload(fileId, senderId);
        await filesService.completeUpload(fileId, senderId);
    });

    async function createDelivery(receiverParticipantId: string) {
        return deliveriesService.createDelivery(
            fileId,
            receiverParticipantId,
        );
    }

    async function download(deliveryId: string, participantId: string) {
        return fetch(`${baseUrl}/transfer/deliveries/${deliveryId}/content`, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${participantId}`,
            },
        });
    }

    async function waitForDeliveryStatus(
        deliveryId: string,
        expectedStatus: string,
        timeoutMs = 1000,
    ) {
        const startedAt = Date.now();

        while (Date.now() - startedAt < timeoutMs) {
            const delivery = await deliveriesService.getDelivery(deliveryId);

            if (delivery.status === expectedStatus) {
                return delivery;
            }

            await new Promise((resolve) => setTimeout(resolve, 10));
        }

        throw new Error(
            `Delivery ${deliveryId} did not reach status "${expectedStatus}"`,
        );
    }

    it('should download the complete file successfully', async () => {
        const delivery = await createDelivery(receiverId);

        const response = await download(delivery.id, receiverId);

        expect(response.status).toBe(200);

        expect(await response.text()).toBe(content.toString());

        expect(response.headers.get('content-type')).toContain('text/plain');

        expect(response.headers.get('content-length')).toBe(
            content.length.toString(),
        );

        const updatedDelivery = await waitForDeliveryStatus(
            delivery.id,
            'completed',
        );

        expect(updatedDelivery.status).toBe('completed');
        expect(updatedDelivery.bytesSent).toBe(content.length);
    });

    it('should reject a request without authorization', async () => {
        const delivery = await createDelivery(receiverId);

        const response = await fetch(
            `${baseUrl}/transfer/deliveries/${delivery.id}/content`,
            { method: 'GET' },
        );

        expect(response.status).toBe(401);
    });

    it('should reject an invalid receiver participant', async () => {
        const delivery = await createDelivery(receiverId);

        const response = await download(
            delivery.id,
            randomUUID(),
        );

        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(response.status).toBeLessThan(500);
    });

    it('should allow two receivers to download the same file independently', async () => {
        const receiverTwo =
            await participantsService.createReceiverParticipant(sessionId);

        const deliveryOne = await createDelivery(receiverId);
        const deliveryTwo = await createDelivery(receiverTwo.id);

        const [responseOne, responseTwo] = await Promise.all([
            download(deliveryOne.id, receiverId),
            download(deliveryTwo.id, receiverTwo.id),
        ]);

        expect(responseOne.status).toBe(200);
        expect(responseTwo.status).toBe(200);

        const [bodyOne, bodyTwo] = await Promise.all([
            responseOne.arrayBuffer(),
            responseTwo.arrayBuffer(),
        ]);

        expect(Buffer.from(bodyOne)).toEqual(content);
        expect(Buffer.from(bodyTwo)).toEqual(content);

        const [updatedDeliveryOne, updatedDeliveryTwo] = await Promise.all([
            waitForDeliveryStatus(deliveryOne.id, 'completed'),
            waitForDeliveryStatus(deliveryTwo.id, 'completed'),
        ]);

        expect(updatedDeliveryOne.status).toBe('completed');
        expect(updatedDeliveryTwo.status).toBe('completed');

        expect(updatedDeliveryOne.bytesSent).toBe(content.length);
        expect(updatedDeliveryTwo.bytesSent).toBe(content.length);
    });

    it('should reject a receiver trying to use another receiver delivery', async () => {
        const receiverTwo =
            await participantsService.createReceiverParticipant(sessionId);

        const delivery = await createDelivery(receiverId);

        const response = await download(
            delivery.id,
            receiverTwo.id,
        );

        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(response.status).toBeLessThan(500);
    });

    it('should fail the delivery when the read stream errors asynchronously', async () => {
        const delivery = await createDelivery(receiverId);

        const failingStream = Readable.from(
            (async function* () {
                yield Buffer.from('Partial data');

                throw new Error('Disk read failed');
            })(),
        );

        jest.spyOn(spoolService, 'createReadStream')
            .mockReturnValue(
                failingStream as ReturnType<SpoolService['createReadStream']>,
            );

        const response = await download(delivery.id, receiverId);

        expect(response.status).toBe(200);

        // The HTTP response has already started, but the stream fails
        // while the receiver is consuming its body.
        await expect(response.arrayBuffer()).rejects.toThrow();

        await waitForDeliveryStatus(delivery.id, 'failed');
    });
});
