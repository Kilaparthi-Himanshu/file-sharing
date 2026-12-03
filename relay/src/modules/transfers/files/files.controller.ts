import {
    Body,
    Controller,
    Get,
    Param,
    Post,
    Req,
    UnauthorizedException,
} from '@nestjs/common';

import type { FastifyRequest } from 'fastify';

import { SessionsService } from '../sessions/sessions.service';
import { FilesService } from './files.service';

import type { AnnounceFileInput } from './files.service';
import type { FileTransfer } from '../domain';

interface FileMetadataResponse {
    fileId: string;
    name: string;
    size: number;
    mimeType: string;
    uploadStatus: FileTransfer['uploadStatus'];
}

function toFileMetadata(file: FileTransfer): FileMetadataResponse {
    return {
        fileId: file.id,
        name: file.name,
        size: file.size,
        mimeType: file.mimeType,
        uploadStatus: file.uploadStatus,
    };
}

@Controller('transfers/:transferCode/files')
export class FilesController {
    constructor(
        private readonly sessionsService: SessionsService,
        private readonly filesService: FilesService,
    ) {}

    private getParticipantId(request: FastifyRequest): string {
        const authorization = request.headers.authorization;

        if (!authorization?.startsWith('Bearer ')) {
            throw new UnauthorizedException();
        }

        const participantId = authorization.slice(7).trim();

        if (!participantId) {
            throw new UnauthorizedException();
        }

        return participantId;
    }

    @Post()
    async announceFile(
        @Param('transferCode') transferCode: string,
        @Body() body: AnnounceFileInput,
        @Req() request: FastifyRequest,
    ): Promise<FileMetadataResponse> {
        const participantId = this.getParticipantId(request);

        const session =
            await this.sessionsService.getSessionByTransferCode(
                transferCode,
            );

        const file = await this.filesService.announceFile(
            session.id,
            participantId,
            body,
        );

        return toFileMetadata(file);
    }

    @Get()
    async getAvailableFiles(
        @Param('transferCode') transferCode: string,
        @Req() request: FastifyRequest,
    ): Promise<FileMetadataResponse[]> {
        const participantId = this.getParticipantId(request);

        const session =
            await this.sessionsService.getSessionByTransferCode(
                transferCode,
            );

        const files =
            await this.filesService.getAvailableFilesForReceiver(
                session.id,
                participantId,
            );

        return files.map(toFileMetadata);
    }
}
