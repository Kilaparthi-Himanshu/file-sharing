import {
    Controller,
    HttpCode,
    HttpStatus,
    Param,
    Put,
    Req,
    UnauthorizedException,
} from '@nestjs/common';

import type { FastifyRequest } from 'fastify';

import { FileUploadService } from './file-upload.service';
import { FilesService } from './files.service';
import { StreamConnectionsService } from '../stream-connections/stream-connections.service';

@Controller('transfer/files')
export class FileUploadController {
    constructor(
        private readonly fileUploadService: FileUploadService,
        private readonly filesService: FilesService,
        private readonly streamConnectionsService: StreamConnectionsService,
    ) {}

    @Put(':fileId/content')
    @HttpCode(HttpStatus.NO_CONTENT)
    async upload(
        @Param('fileId') fileId: string,
        @Req() request: FastifyRequest,
    ): Promise<void> {
        const authorization = request.headers.authorization;

        if (!authorization?.startsWith('Bearer ')) {
            throw new UnauthorizedException();
        }

        const senderParticipantId = authorization.slice(7);

        // Retrieve the file to obtain its session ID.
        const file = await this.filesService.getFile(fileId);

        // Create a connection for this upload.
        const connection =
            await this.streamConnectionsService.createUploadConnection(
                file.sessionId,
                fileId,
                senderParticipantId,
            );

        let activated = false;

        try {
            // Transition connection: opening -> active.
            await this.streamConnectionsService.activateConnection(
                connection.id,
            );

            activated = true;

            // Stream the request body to disk.
            await this.fileUploadService.upload(
                fileId,
                senderParticipantId,
                request.raw,
                async (bytesTransferred) => {
                    await this.streamConnectionsService.updateProgress(
                        connection.id,
                        bytesTransferred,
                    );
                },
            );

            // Transition connection: active -> completed.
            await this.streamConnectionsService.completeConnection(
                connection.id,
            );
        } catch (error) {
            const reason =
                error instanceof Error ? error.message : 'Upload failed';

            // Keep connection state consistent when the upload fails.
            if (activated) {
                await this.streamConnectionsService
                    .failConnection(connection.id, reason)
                    .catch(() => undefined);
            } else {
                await this.streamConnectionsService
                    .abortConnection(connection.id)
                    .catch(() => undefined);
            }

            throw error;
        }
    }
}