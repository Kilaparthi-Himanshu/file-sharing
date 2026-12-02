import {
    Controller,
    Get,
    HttpStatus,
    Param,
    Req,
    Res,
    UnauthorizedException,
} from '@nestjs/common';

import type { FastifyReply, FastifyRequest } from 'fastify';

import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';

import { FileDownloadService } from './file-download.service';
import { StreamConnectionsService } from '../stream-connections/stream-connections.service';

@Controller('transfer/deliveries')
export class FileDownloadController {
    constructor(
        private readonly fileDownloadService: FileDownloadService,
        private readonly streamConnectionsService: StreamConnectionsService,
    ) {}

    @Get(':deliveryId/content')
    async download(
        @Param('deliveryId') deliveryId: string,
        @Req() request: FastifyRequest,
        @Res() reply: FastifyReply,
    ): Promise<void> {
        const authorization = request.headers.authorization;

        if (!authorization?.startsWith('Bearer ')) {
            throw new UnauthorizedException();
        }

        const receiverParticipantId = authorization.slice(7);
        
        const prepared = await this.fileDownloadService.prepareDownload(
            deliveryId,
            receiverParticipantId,
        );

        const { connection, file, stream } = prepared;

        // Prevent Nest/Fastify from trying to handle the response again.
        reply.hijack();

        const safeFilename = file.name.replace(/["\r\n]/g, '_');

        reply.raw.writeHead(HttpStatus.OK, {
            'Content-Type': file.mimeType || 'application/octet-stream',
            'Content-Length': file.size,
            'Content-Disposition': `attachment; filename="${safeFilename}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
        });

        let bytesTransferred = 0;
        let lastReportedBytes = 0;

        const progressStream = new Transform({
             transform: async (chunk: Buffer, _encoding, callback) => {
                bytesTransferred += chunk.length;

                try {
                    if (
                        bytesTransferred - lastReportedBytes >=
                        1024 * 1024
                    ) {
                        await this.streamConnectionsService.updateProgress(
                            connection.id,
                            bytesTransferred,
                        );

                        lastReportedBytes = bytesTransferred;
                    }

                    callback(null, chunk);
                } catch (error) {
                    callback(error as Error);
                }
            },

            flush: async (callback) => {
                try {
                    if (bytesTransferred !== lastReportedBytes) {
                        await this.streamConnectionsService.updateProgress(
                            connection.id,
                            bytesTransferred,
                        );
                    }

                    callback();
                } catch (error) {
                    callback(error as Error);
                }
            },
        });

        try {
            // Stream disk -> progress tracker -> HTTP response.
            await pipeline(stream, progressStream, reply.raw);

            // Only mark complete after the response pipeline succeeds.
            await this.streamConnectionsService.completeConnection(
                connection.id,
            );
        } catch (error) {
            await this.streamConnectionsService
                .failConnection(
                    connection.id,
                    'Download stream failed or was interrupted',
                )
                .catch(() => undefined);

            if (!reply.raw.destroyed) {
                reply.raw.destroy(error as Error);
            }
        }
    }
}
