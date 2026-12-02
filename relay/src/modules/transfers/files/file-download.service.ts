import { Injectable } from '@nestjs/common';
import type { ReadStream } from 'node:fs';

import type { FileTransfer, StreamConnection } from '../domain';

import { FilesService } from './files.service';
import { DeliveriesService } from '../deliveries/deliveries.service';
import { StreamConnectionsService } from '../stream-connections/stream-connections.service';
import { SpoolService } from '../spool/spool.service';

export interface PreparedDownload {
    connection: StreamConnection;
    file: FileTransfer;
    stream: ReadStream;
}

@Injectable()
export class FileDownloadService {
    constructor (
        private readonly filesService: FilesService,
        private readonly deliveriesService: DeliveriesService,
        private readonly streamConnectionsService: StreamConnectionsService,
        private readonly spoolService: SpoolService,
    ) {}

    async prepareDownload(deliveryId: string, receiverParticipantId: string): Promise<PreparedDownload> {
        // Create an authorized download connection.
        const connection = await this.streamConnectionsService.createDownloadConnection(
            deliveryId,
            receiverParticipantId,
        );

        // Activate the connection and start the delivery lifecycle.
        const activeConnection = await this.streamConnectionsService.activateConnection(connection.id);

        // Retrieve the file metadata.
        const file = await this.filesService.getFile(
            activeConnection.fileId,
        );

        // Open a new independent disk read stream for this receiver.
        const stream = this.spoolService.createReadStream(file.id);
        
        return {
            connection: activeConnection,
            file,
            stream,
        };
    }
}
