import {
    Controller,
    Get,
    Put,
    Param,
    Req,
    Res,
    HttpCode,
    HttpStatus,
    UnauthorizedException,
    ForbiddenException,
    ConflictException,
} from '@nestjs/common';

import type { FastifyRequest, FastifyReply } from 'fastify';

import { ChunkBrokerService } from './chunk-broker.service';
import { ParticipantsService } from '../participants/participants.service';
import { SessionsService } from '../sessions/sessions.service';

@Controller('transfer/sender')
export class ChunkBrokerController {
    constructor(
        private readonly chunkBroker: ChunkBrokerService,
        private readonly participantsService: ParticipantsService,
        private readonly sessionsService: SessionsService,
    ) {}

    /**
     * Resolve and authorize the sender.
     * The bearer token is the sender participant ID,
     * matching the existing relay authentication model.
     */
    private async getAuthorizedSenderSession(
        request: FastifyRequest,
    ): Promise<string> {
        const authorization = request.headers.authorization;

        if (!authorization?.startsWith('Bearer ')) {
            throw new UnauthorizedException();
        }

        const participantId = authorization.slice(7);

        const participant =
            await this.participantsService.getParticipant(participantId);

        if (
            participant.role !== 'sender' ||
            !participant.permissions.canSend
        ) {
            throw new ForbiddenException('Sender permission required');
        }

        if (participant.status !== 'active') {
            throw new ForbiddenException('Sender is not active');
        }

        const session = await this.sessionsService.getSession(
            participant.sessionId,
        );

        if (
            session.status !== 'active' ||
            session.senderParticipantId !== participant.id
        ) {
            throw new ConflictException('Sender session is not active');
        }

        return session.id;
    }

    /**
     * Sender long-polls for the next chunk request.
     *
     * 200: Work available.
     * 204: No work available before timeout.
     */
    @Get('work')
    async getWork(
        @Req() request: FastifyRequest,
        @Res() reply: FastifyReply,
    ): Promise<void> {
        const sessionId =
            await this.getAuthorizedSenderSession(request);

        const work = await this.chunkBroker.waitForWork(sessionId);

        if (!work) {
            reply.code(HttpStatus.NO_CONTENT).send();
            return;
        }

        reply.code(HttpStatus.OK).send(work);
    }

    /**
     * Sender submits exactly the requested chunk.
     *
     * The request body is streamed directly into
     * the receiver's PassThrough stream.
     */
    @Put('chunks/:requestId')
    @HttpCode(HttpStatus.NO_CONTENT)
    async submitChunk(
        @Param('requestId') requestId: string,
        @Req() request: FastifyRequest,
    ): Promise<void> {
        const sessionId =
            await this.getAuthorizedSenderSession(request);

        await this.chunkBroker.submitChunk(
            sessionId,
            requestId,
            request.raw,
        );
    }
}
