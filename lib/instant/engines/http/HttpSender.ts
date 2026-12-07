import {
    HttpRelayClient,
    type ChunkWork,
} from "./HttpRelayClient";

export interface HttpSenderProgress {
    file: File;
    fileIndex: number;
    totalFiles: number;
    bytesUploaded: number;
    fileSize: number;
}

export interface HttpSenderResult {
    transferId: string;
    sessionId: string;
    senderParticipantId: string;
    uploadedFiles: Array<{
        fileId: string;
        name: string;
        size: number;
        mimeType: string;
    }>;
}

export class HttpSender {
    constructor(
        private readonly relay: HttpRelayClient,
    ) {}

    async send(
        files: File[],
        signal: AbortSignal,
        onProgress?: (progress: HttpSenderProgress) => void,
    ): Promise<HttpSenderResult> {
        if (files.length === 0) {
            throw new Error("At least one file is required");
        }

        const transfer = await this.relay.createTransfer();

        const transferId = transfer.transferId;
        const sessionId = transfer.session.id;
        const senderParticipantId = transfer.senderParticipant.id;

        const uploadedFiles: HttpSenderResult["uploadedFiles"] = [];

        // Keep track of announced files and their progress.
        const filesById = new Map<
            string,
            { file: File; index: number; bytesUploaded: number }
        >();

        // 1. Announce every file before servicing receiver requests.
        for (let index = 0; index < files.length; index++) {
            signal.throwIfAborted();

            const file = files[index];

            const announcedFile = await this.relay.announceFile(
                transferId,
                senderParticipantId,
                {
                    name: file.name,
                    size: file.size,
                    mimeType: file.type || "application/octet-stream",
                },
            );

            filesById.set(announcedFile.fileId, {
                file,
                index,
                bytesUploaded: 0,
            });

            uploadedFiles.push({
                fileId: announcedFile.fileId,
                name: file.name,
                size: file.size,
                mimeType: file.type || "application/octet-stream",
            });
        }

        // 2. Keep servicing chunk requests until cancelled.
        while (!signal.aborted) {
            let work: ChunkWork | null;

            try {
                work = await this.relay.getSenderWork(
                    senderParticipantId,
                    signal,
                );
            } catch (error) {
                if (signal.aborted) {
                    break;
                }

                throw error;
            }

            // The broker's long-poll timed out without work.
            if (!work) {
                continue;
            }

            const fileState = filesById.get(work.fileId);

            if (!fileState) {
                throw new Error(
                    `Broker requested an unknown file: ${work.fileId}`,
                );
            }

            const { file, index } = fileState;

            // Validate the requested range before reading the file.
            if (
                work.offset < 0 ||
                work.length <= 0 ||
                work.offset + work.length > file.size
            ) {
                throw new Error(
                    `Invalid chunk range for ${file.name}: ` +
                    `offset=${work.offset}, length=${work.length}`,
                );
            }

            // Read only the requested portion of the file.
            const chunk = file.slice(
                work.offset,
                work.offset + work.length,
            );

            try {
                await this.relay.submitChunk(
                    senderParticipantId,
                    work,
                    chunk,
                    signal,
                );
            } catch (error) {
                if (signal.aborted) {
                    break;
                }

                throw error;
            }

            // Update progress only after successful submission.
            fileState.bytesUploaded += chunk.size;

            onProgress?.({
                file,
                fileIndex: index,
                totalFiles: files.length,
                bytesUploaded: fileState.bytesUploaded,
                fileSize: file.size,
            });
        }

        return {
            transferId,
            sessionId,
            senderParticipantId,
            uploadedFiles,
        };
    }
}
