import { Injectable } from "@nestjs/common";
import { Participant, TransferSession } from "./domain";
import { SessionsService } from "./sessions/sessions.service";
import { ParticipantsService } from "./participants/participants.service";
import { randomInt, randomUUID } from "node:crypto";

const TRANSFER_CODE_ALPHABET =
    "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const TRANSFER_CODE_LENGTH = 6;

function generateTransferCode(): string {
    let code = "";

    for (let i = 0; i < TRANSFER_CODE_LENGTH; i++) {
        code += TRANSFER_CODE_ALPHABET[
            randomInt(TRANSFER_CODE_ALPHABET.length)
        ];
    }

    return code;
}

export interface CreateTransferResult {
    transferId: string;
    session: TransferSession;
    senderParticipant: Participant;
}

@Injectable()
export class TransfersService {
    constructor(
        private readonly sessionsService: SessionsService,
        private readonly participantService: ParticipantsService,
    ) {}

    async createTransfer(): Promise<CreateTransferResult> {
        const senderParticipantId = randomUUID();

        let session: TransferSession | null = null;

        // Generate a unique public transfer code.
        for (let attempt = 0; attempt < 5; attempt++) {
            const transferCode = generateTransferCode();

            try {
                session = await this.sessionsService.createSession(
                    senderParticipantId,
                    transferCode,
                );

                break;
            } catch (error) {
                // Retry only if the generated code collided.
                // Other errors should propagate.
                if (
                    error instanceof Error &&
                    error.message.includes("Transfer code") &&
                    error.message.includes("already exists")
                ) {
                    continue;
                }

                throw error;
            }
        }

        if (!session) {
            throw new Error("Unable to generate a unique transfer code");
        }

        try {
            const senderParticipant =
                await this.participantService.createSenderParticipant(
                    session.id,
                    senderParticipantId,
                );

            return {
                transferId: session.transferCode,
                session,
                senderParticipant,
            };
        } catch (error) {
            await this.sessionsService.deleteSession(session.id);
            throw error;
        }
    }

    async joinTransfer(transferCode: string) {
        const session = await this.sessionsService.getSessionByTransferCode(transferCode);

        const receiverParticipant = await this.participantService.createReceiverParticipant(session.id);

        return {
            transferCode: session.transferCode,
            receiverParticipant,
        };
    }
}
