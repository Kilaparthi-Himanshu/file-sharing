
import { jest } from '@jest/globals';

import { Test, TestingModule } from '@nestjs/testing';
import {
    FastifyAdapter,
    NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { ConfigService } from '@nestjs/config';

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AddressInfo } from 'node:net';

import { TransfersModule } from './transfers.module';

import { TransfersService } from './transfers.service';
import { ParticipantsService } from './participants/participants.service';
import { SpoolService } from './spool/spool.service';

describe('HTTP Transfer Flow (e2e)', () => {
    let app: NestFastifyApplication;
    let moduleRef: TestingModule;

    let transfersService: TransfersService;
    let participantsService: ParticipantsService;

    let spoolService: SpoolService;
    let spoolDirectory: string;

    let baseUrl: string;

    let transferCode: string;
    let senderId: string;
    let receiverId: string;

    const content = Buffer.from(
        'Hello from BlinkShare HTTP Relay!',
    );

    const fileInput = {
        name: 'test.txt',
        size: content.length,
        mimeType: 'text/plain',
    };

    beforeAll(async () => {
        spoolDirectory = await mkdtemp(
            join(tmpdir(), 'blinkshare-flow-'),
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
    });

    afterAll(async () => {
        await app.close();

        await rm(spoolDirectory, {
            recursive: true,
            force: true,
        });
    });

    beforeEach(async () => {
        const transfer = await transfersService.createTransfer();

        transferCode = transfer.transferId;
        senderId = transfer.senderParticipant.id;

        const receiver =
            await participantsService.createReceiverParticipant(
                transfer.session.id,
            );

        receiverId = receiver.id;
    });

    it('completes a complete sender-to-receiver HTTP transfer', async () => {
        // 1. Sender announces a file.
        const announceResponse = await fetch(
            `${baseUrl}/transfers/${transferCode}/files`,
            {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${senderId}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(fileInput),
            },
        );

        expect(announceResponse.status).toBe(201);

        const announcedFile = await announceResponse.json() as {
            fileId: string;
            name: string;
            size: number;
            mimeType: string;
            uploadStatus: string;
        };

        expect(announcedFile).toMatchObject({
            name: fileInput.name,
            size: fileInput.size,
            mimeType: fileInput.mimeType,
            uploadStatus: 'announced',
        });

        // 2. Sender uploads the actual file bytes.
        const uploadResponse = await fetch(
            `${baseUrl}/transfer/files/${announcedFile.fileId}/content`,
            {
                method: 'PUT',
                headers: {
                    Authorization: `Bearer ${senderId}`,
                    'Content-Type': 'application/octet-stream',
                },
                body: content,
            },
        );

        expect(uploadResponse.status).toBe(204);

        // 3. Receiver discovers the available file.
        const manifestResponse = await fetch(
            `${baseUrl}/transfers/${transferCode}/files`,
            {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${receiverId}`,
                },
            },
        );

        expect(manifestResponse.status).toBe(200);

        const manifest = await manifestResponse.json() as Array<{
            fileId: string;
            name: string;
            size: number;
            mimeType: string;
            uploadStatus: string;
        }>;

        expect(manifest).toHaveLength(1);

        expect(manifest[0]).toMatchObject({
            fileId: announcedFile.fileId,
            name: fileInput.name,
            size: fileInput.size,
            mimeType: fileInput.mimeType,
            uploadStatus: 'available',
        });

        // 4. Receiver requests a delivery.
        const deliveryResponse = await fetch(
            `${baseUrl}/transfers/${transferCode}/files/${announcedFile.fileId}/deliveries`,
            {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${receiverId}`,
                },
            },
        );

        expect(deliveryResponse.status).toBe(201);

        const delivery = await deliveryResponse.json() as {
            deliveryId: string;
            status: string;
            bytesSent: number;
        };

        expect(delivery).toMatchObject({
            status: 'pending',
            bytesSent: 0,
        });

        expect(delivery.deliveryId).toBeDefined();

        // 5. Receiver downloads the file.
        const downloadResponse = await fetch(
            `${baseUrl}/transfer/deliveries/${delivery.deliveryId}/content`,
            {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${receiverId}`,
                },
            },
        );

        expect(downloadResponse.status).toBe(200);

        const downloadedContent = Buffer.from(
            await downloadResponse.arrayBuffer(),
        );

        // 6. Verify the downloaded bytes.
        expect(downloadedContent).toEqual(content);

        expect(downloadResponse.headers.get('content-type'))
            .toContain('text/plain');

        expect(downloadResponse.headers.get('content-length'))
            .toBe(content.length.toString());
    });
});
