const RELAY_BASE_URL = process.env.NEXT_PUBLIC_RELAY_URL;

if (!RELAY_BASE_URL) {
    throw new Error("NEXT_PUBLIC_RELAY_URL is not configured");
}

export type CreateTransferResponse = {
    transferId: string;
    session: {
        id: string;
        transferCode: string;
        status: string;
    };
    senderParticipant: {
        id: string;
        role: "sender";
    };
};

export type RelayFile = {
    fileId: string;
    name: string;
    size: number;
    mimeType: string;
    uploadStatus: string;
};

export type AnnounceFileInput = {
    name: string;
    size: number;
    mimeType: string;
};

export type CreateDeliveryResponse = {
    deliveryId: string;
    status: string;
    bytesSent: number;
};

export type ChunkWork = {
    requestId: string;
    deliveryId: string;
    fileId: string;
    offset: number;
    length: number;
};

export class HttpRelayClient {
    private readonly baseUrl: string;

    constructor(baseUrl: string = RELAY_BASE_URL!) {
        this.baseUrl = baseUrl.replace(/\/+$/, "");
    }

    private async request<T>(
        path: string,
        options: RequestInit = {},
        participantId?: string,
    ): Promise<T> {
        const headers = new Headers(options.headers);

        if (options.body && !(options.body instanceof Blob)) {
            headers.set("Content-Type", "application/json");
        }

        if (participantId) {
            headers.set(
                "Authorization",
                `Bearer ${participantId}`,
            );
        }

        const response = await fetch(
            `${this.baseUrl}${path}`,
            {
                ...options,
                headers,
                cache: "no-store",
            },
        );

        if (!response.ok) {
            return undefined as T;
        }

        return response.json() as Promise<T>;
    }

    async createTransfer(): Promise<CreateTransferResponse> {
        return this.request<CreateTransferResponse>(
            "/transfers",
            {
                method: "POST",
            },
        );
    }

    async announceFile(
        transferCode: string,
        participantId: string,
        file: AnnounceFileInput,
    ): Promise<RelayFile> {
        return this.request<RelayFile>(
            `/transfers/${encodeURIComponent(transferCode)}/files`,
            {
                method: "POST",
                body: JSON.stringify(file),
            },
            participantId,
        );
    }

    async uploadFile(
        fileId: string,
        participantId: string,
        file: File,
        onProgress?: (bytesUploaded: number) => void,
    ): Promise<void> {
        // XMLHttpRequest is used here because fetch does not
        // provide browser upload progress events.
        await new Promise<void>((resolve, reject) => {
            const xhr = new XMLHttpRequest();

            xhr.open(
                "PUT",
                `${this.baseUrl}/transfer/files/${encodeURIComponent(fileId)}/content`,
            );

            xhr.setRequestHeader(
                "Authorization",
                `Bearer ${participantId}`,
            );

            xhr.upload.onprogress = (event) => {
                if (event.lengthComputable) {
                    onProgress?.(event.loaded);
                }
            }

            xhr.onload = () => {
                if (xhr.status >= 200 && xhr.status < 300) {
                    resolve();
                } else {
                    reject(
                        new Error(`Upload failed (${xhr.status}): ${xhr.responseText}`),
                    );
                }
            }

            xhr.onerror = () => {
                reject(new Error("Network error during upload"));
            }

            xhr.onabort = () => {
                reject(new Error("Upload was aborted"));
            }

            xhr.send(file);
        });
    }

    async getAvailableFiles(
        transferCode: string,
        participantId: string,
    ): Promise<RelayFile[]> {
        return this.request<RelayFile[]>(
            `/transfers/${encodeURIComponent(transferCode)}/files`,
            {
                method: "GET",
            },
            participantId,
        );
    }

    async createDelivery(
        transferCode: string,
        fileId: string,
        participantId: string,
    ): Promise<CreateDeliveryResponse> {
        return this.request<CreateDeliveryResponse>(
            `/transfers/${encodeURIComponent(transferCode)}/files/${encodeURIComponent(fileId)}/deliveries`,
            {
                method: "POST",
            },
            participantId,
        );
    }

    async downloadFile(
        deliveryId: string,
        participantId: string,
        signal?: AbortSignal,
    ): Promise<Response> {
        const response = await fetch(
            `${this.baseUrl}/transfer/deliveries/${encodeURIComponent(deliveryId)}/content`,
            {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${participantId}`,
                },
                cache: "no-store",
                signal,
            },
        );

        if (!response.ok) {
            const body = await response.json().catch(() => null);

            throw new Error(
                body?.message ??
                `Download failed (${response.status})`,
            );
        }

        return response;
    }

    async getSenderWork(
    participantId: string,
    signal?: AbortSignal,
): Promise<ChunkWork | null> {
    const response = await fetch(
        `${this.baseUrl}/transfer/sender/work`,
        {
            method: "GET",
            headers: {
                Authorization: `Bearer ${participantId}`,
            },
            cache: "no-store",
            signal,
        },
    );

    // No work arrived during the broker's polling window.
    if (response.status === 204) {
        return null;
    }

    if (!response.ok) {
        const body = await response.json().catch(() => null);

        throw new Error(
            body?.message ??
            `Failed to get sender work (${response.status})`,
        );
    }

    return response.json() as Promise<ChunkWork>;
}

    async submitChunk(
        participantId: string,
        work: ChunkWork,
        chunk: Blob,
        signal?: AbortSignal,
    ): Promise<void> {
        if (chunk.size !== work.length) {
            throw new Error(
                `Invalid chunk size: expected ${work.length}, got ${chunk.size}`,
            );
        }

        const response = await fetch(
            `${this.baseUrl}/transfer/sender/chunks/${encodeURIComponent(work.requestId)}`,
            {
                method: "PUT",
                headers: {
                    Authorization: `Bearer ${participantId}`,
                },
                body: chunk,
                cache: "no-store",
                signal,
            },
        );

        if (!response.ok) {
            const body = await response.json().catch(() => null);

            throw new Error(
                body?.message ??
                `Chunk upload failed (${response.status})`,
            );
        }
    }
}
