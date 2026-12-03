import { jest } from '@jest/globals';

import { Test, TestingModule } from '@nestjs/testing';

import { TransfersModule } from '../transfers.module';
import { TransfersService } from '../transfers.service';
import { ParticipantsService } from '../participants/participants.service';
import { DeliveriesService } from '../deliveries/deliveries.service';
import { StreamConnectionsService } from '../stream-connections/stream-connections.service';
import {
    STREAM_CONNECTIONS_REPOSITORY,
} from '../stream-connections/stream-connections.repository';
import type {
    StreamConnectionsRepository,
} from '../stream-connections/stream-connections.repository';

import { FilesService } from './files.service';
import { FileDownloadService } from './file-download.service';
import { SpoolService } from '../spool/spool.service';

describe('FileDownloadService', () => {
    let module: TestingModule;

    let service: FileDownloadService;
    let transfersService: TransfersService;
    let participantsService: ParticipantsService;
    let filesService: FilesService;
    let deliveriesService: DeliveriesService;
    let spoolService: SpoolService;

    let repository: StreamConnectionsRepository;

    let sessionId: string;
    let senderId: string;
    let receiverId: string;
    let fileId: string;

    beforeEach(async () => {
        module = await Test.createTestingModule({
            imports: [TransfersModule],
        }).compile();

        service = module.get(FileDownloadService);
        transfersService = module.get(TransfersService);
        participantsService = module.get(ParticipantsService);
        filesService = module.get(FilesService);
        deliveriesService = module.get(DeliveriesService);
        spoolService = module.get(SpoolService);

        repository = module.get(STREAM_CONNECTIONS_REPOSITORY);

        const transfer = await transfersService.createTransfer();

        sessionId = transfer.session.id;
        senderId = transfer.senderParticipant.id;

        const receiver =
            await participantsService.createReceiverParticipant(sessionId);

        receiverId = receiver.id;

        const file = await filesService.announceFile(sessionId, senderId, {
            name: 'test.txt',
            size: 1024,
            mimeType: 'text/plain',
        });

        fileId = file.id;
    });

    afterEach(async () => {
        jest.restoreAllMocks();
        await module.close();
    });

    async function createDownloadDelivery(): Promise<string> {
        await filesService.startUpload(fileId, senderId);
        await filesService.completeUpload(fileId, senderId);

        const delivery = await deliveriesService.createDelivery(
            fileId,
            receiverId,
        );

        return delivery.id;
    }

    async function expectDownloadFailed(
        deliveryId: string,
    ): Promise<void> {
        const delivery = await deliveriesService.getDelivery(deliveryId);

        expect(delivery.status).toBe('failed');

        const connections = await repository.findByFileId(fileId);

        const downloadConnection = connections.find(
            (connection) => connection.deliveryId === deliveryId,
        );

        expect(downloadConnection).toBeDefined();
        expect(downloadConnection?.status).toBe('failed');
    }

    it('should mark the connection and delivery as failed when file metadata retrieval fails', async () => {
        const deliveryId = await createDownloadDelivery();

        const originalGetFile = filesService.getFile.bind(filesService);

        const getFileSpy = jest.spyOn(filesService, 'getFile');

        // createDownloadConnection() retrieves the file once for authorization.
        // The next retrieval happens inside prepareDownload().
        getFileSpy
            .mockImplementationOnce((id) => originalGetFile(id))
            .mockRejectedValueOnce(new Error('Metadata retrieval failed'));

        await expect(
            service.prepareDownload(deliveryId, receiverId),
        ).rejects.toThrow('Metadata retrieval failed');

        await expectDownloadFailed(deliveryId);
    });

    it('should mark the connection and delivery as failed when opening the read stream fails', async () => {
        const deliveryId = await createDownloadDelivery();

        jest.spyOn(spoolService, 'createReadStream')
            .mockImplementationOnce(() => {
                throw new Error('Unable to open read stream');
            });

        await expect(
            service.prepareDownload(deliveryId, receiverId),
        ).rejects.toThrow('Unable to open read stream');

        await expectDownloadFailed(deliveryId);
    });
});
