import {
    Injectable,
    NotFoundException,
} from '@nestjs/common';

import type { FileTransfer, StreamConnection } from '../domain';

import { FilesService } from './files.service';
import { StreamConnectionsService } from '../stream-connections/stream-connections.service';
import { ChunkBrokerService } from '../chunk-broker/chunk-broker.service';

import type { PassThrough } from 'node:stream';

export interface PreparedDownload {
    connection: StreamConnection;
    file: FileTransfer;
    stream: PassThrough;
}

@Injectable()
export class FileDownloadService {
    constructor(
        private readonly filesService: FilesService,
        private readonly streamConnectionsService: StreamConnectionsService,
        private readonly chunkBroker: ChunkBrokerService,
    ) {}

    async prepareDownload(
        deliveryId: string,
        receiverParticipantId: string,
    ): Promise<PreparedDownload> {
        // Authorize the receiver and create a download connection.
        const connection =
            await this.streamConnectionsService.createDownloadConnection(
                deliveryId,
                receiverParticipantId,
            );

        const activeConnection =
            await this.streamConnectionsService.activateConnection(
                connection.id,
            );

        try {
            const file = await this.filesService.getFile(
                activeConnection.fileId,
            );

            // Create a live stream backed by sender-provided chunks.
            const stream = this.chunkBroker.createDeliveryStream(
                activeConnection.sessionId,
                deliveryId,
                file.id,
                file.size,
            );

            return {
                connection: activeConnection,
                file,
                stream,
            };
        } catch (error) {
            await this.streamConnectionsService
                .failConnection(
                    activeConnection.id,
                    'Failed to prepare relay download stream',
                )
                .catch(() => undefined);

            throw error;
        }
    }
}
