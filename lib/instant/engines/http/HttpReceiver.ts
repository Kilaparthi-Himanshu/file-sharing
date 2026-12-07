import { HttpRelayClient, type RelayFile } from "./HttpRelayClient";

export interface HttpReceiverProgress {
    file: RelayFile;
    bytesDownloaded: number;
    fileSize: number;
}

export interface HttpReceiverResult {
    file: RelayFile;
    blob: Blob;
}

export class HttpReceiver {
    constructor(
        private readonly relay: HttpRelayClient,
    ) {}

    async receive(
        transferCode: string,
        file: RelayFile,
        receiverParticipantId: string,
        signal: AbortSignal,
        onProgress?: (progress: HttpReceiverProgress) => void,
    ): Promise<HttpReceiverResult> {
        // 1. Ask the relay to create an independent delivery.
        const delivery = await this.relay.createDelivery(
            transferCode,
            file.fileId,
            receiverParticipantId,
        );

        signal.throwIfAborted();

        // 2. Open the streaming download.
        const response = await this.relay.downloadFile(
            delivery.deliveryId,
            receiverParticipantId,
            signal,
        );

        if (!response.body) {
            throw new Error("Download response has no readable stream");
        }

        // 3. Consume the response incrementally.
        const reader = response.body.getReader();
        const chunks: BlobPart[] = [];

        let bytesDownloaded = 0;

        try {
            while (true) {
                signal.throwIfAborted();

                const { done, value } = await reader.read();

                if (done) {
                    break;
                }

                chunks.push(value);
                bytesDownloaded += value.byteLength;

                onProgress?.({
                    file,
                    bytesDownloaded,
                    fileSize: file.size,
                });
            }
        } catch (error) {
            await reader.cancel(error).catch(() => undefined);
            throw error;
        } finally {
            reader.releaseLock();
        }

        if (bytesDownloaded !== file.size) {
            throw new Error(
                `Incomplete download: expected ${file.size} bytes, received ${bytesDownloaded}`,
            );
        }

        // 4. Construct the completed file.
        const blob = new Blob(chunks, {
            type: file.mimeType || "application/octet-stream",
        });

        return {
            file,
            blob,
        };
    }
}
