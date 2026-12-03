import {
    Controller,
    Param,
    Post,
    Req,
    UnauthorizedException,
} from '@nestjs/common';

import type { FastifyRequest } from 'fastify';
import type { FileDelivery } from '../domain';

import { SessionsService } from '../sessions/sessions.service';
import { DeliveriesService } from './deliveries.service';

import { FilesService } from '../files/files.service';

interface DeliveryResponse {
    deliveryId: string;
    status: FileDelivery['status'];
    bytesSent: number;
}

function toDeliveryResponse(
    delivery: FileDelivery,
): DeliveryResponse {
    return {
        deliveryId: delivery.id,
        status: delivery.status,
        bytesSent: delivery.bytesSent,
    };
}

@Controller('transfers/:transferCode/files/:fileId/deliveries')
export class DeliveriesController {
    constructor(
        private readonly sessionsService: SessionsService,
        private readonly filesService: FilesService,
        private readonly deliveriesService: DeliveriesService,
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
    async createDelivery(
        @Param('transferCode') transferCode: string,
        @Param('fileId') fileId: string,
        @Req() request: FastifyRequest,
    ): Promise<DeliveryResponse> {
        const receiverId = this.getParticipantId(request);

        const session =
            await this.sessionsService.getSessionByTransferCode(
                transferCode,
            );

        const file = await this.filesService.getFile(fileId);

        if (file.sessionId !== session.id) {
            throw new UnauthorizedException();
        }

        const delivery = await this.deliveriesService.createDelivery(
            fileId,
            receiverId,
        );

        return toDeliveryResponse(delivery);
    }
}
