import {
    Injectable,
    ConflictException,
    NotFoundException,
    BadRequestException,
} from '@nestjs/common';

import { randomUUID } from 'node:crypto';
import { PassThrough, type Readable } from 'node:stream';

const DEFAULT_CHUNK_SIZE = 1024 * 1024; // 1 MiB
const DEFAULT_WORK_TIMEOUT = 20_000;

export interface ChunkWork {
    requestId: string;
    deliveryId: string;
    fileId: string;
    offset: number;
    length: number;
}

interface DeliveryState {
    sessionId: string;
    deliveryId: string;
    fileId: string;

    fileSize: number;
    chunkSize: number;
    offset: number;

    stream: PassThrough;

    inFlight?: ChunkWork;
    closed: boolean;
}

interface WorkQueue {
    pending: ChunkWork[];
    waiters: Array<(work: ChunkWork | null) => void>;
}

@Injectable()
export class ChunkBrokerService {
    private readonly deliveries = new Map<string, DeliveryState>();

    private readonly requests = new Map<string, DeliveryState>();

    private readonly queues = new Map<string, WorkQueue>();

    private readonly closedSessions = new Set<string>();

    /**
     * Creates an independent receiver stream.
     *
     * No file bytes are stored here.
     * The sender is asked to provide chunks as they are needed.
     */
    createDeliveryStream(
        sessionId: string,
        deliveryId: string,
        fileId: string,
        fileSize: number,
        chunkSize = DEFAULT_CHUNK_SIZE,
    ): PassThrough {
        if (this.closedSessions.has(sessionId)) {
            throw new ConflictException('Sender session is closed');
        }

        if (
            !Number.isSafeInteger(fileSize) ||
            fileSize < 0 ||
            !Number.isSafeInteger(chunkSize) ||
            chunkSize <= 0
        ) {
            throw new BadRequestException('Invalid file or chunk size');
        }

        if (this.deliveries.has(deliveryId)) {
            throw new ConflictException('Delivery stream already exists');
        }

        const stream = new PassThrough({
            highWaterMark: chunkSize,
        });

        const state: DeliveryState = {
            sessionId,
            deliveryId,
            fileId,
            fileSize,
            chunkSize,
            offset: 0,
            stream,
            closed: false,
        };

        this.deliveries.set(deliveryId, state);

        if (fileSize === 0) {
            stream.end();
        } else {
            this.enqueueNextChunk(state);
        }

        stream.once('close', () => {
            if (!state.closed) {
                this.cleanupDelivery(state);
            }
        });

        return stream;
    }

    /**
     * Sender calls this endpoint repeatedly.
     * Returns the next chunk requested by any receiver.
     */
    async waitForWork(
        sessionId: string,
        timeoutMs = DEFAULT_WORK_TIMEOUT,
    ): Promise<ChunkWork | null> {
        if (this.closedSessions.has(sessionId)) {
            return null;
        }

        const queue = this.getQueue(sessionId);

        while (queue.pending.length > 0) {
            const work = queue.pending.shift()!;

            if (this.requests.has(work.requestId)) {
                return work;
            }
        }

        return new Promise((resolve) => {
            let settled = false;

            const finish = (work: ChunkWork | null) => {
                if (settled) return;

                settled = true;
                clearTimeout(timer);

                const index = queue.waiters.indexOf(onWork);

                if (index !== -1) {
                    queue.waiters.splice(index, 1);
                }

                resolve(work);
            };

            const onWork = (work: ChunkWork | null) => {
                finish(work);
            };

            const timer = setTimeout(() => {
                finish(null);
            }, timeoutMs);

            queue.waiters.push(onWork);

            // Handle session closure occurring before this waiter
            // gets an opportunity to receive work.
            if (this.closedSessions.has(sessionId)) {
                finish(null);
            }
        });
    }

    /**
     * Accepts exactly one requested chunk and forwards it
     * directly into the receiver's open HTTP response stream.
     */
    async submitChunk(
        sessionId: string,
        requestId: string,
        source: Readable,
    ): Promise<void> {
        const state = this.requests.get(requestId);

        if (!state || !state.inFlight) {
            throw new NotFoundException('Chunk request not found');
        }

        if (state.sessionId !== sessionId) {
            throw new NotFoundException('Chunk request not found');
        }

        if (this.closedSessions.has(sessionId)) {
            throw new ConflictException('Sender session is closed');
        }

        if (state.closed || state.stream.destroyed) {
            throw new ConflictException('Receiver stream is closed');
        }

        const work = state.inFlight;

        let received = 0;

        try {
            for await (const rawChunk of source) {
                const chunk = Buffer.isBuffer(rawChunk)
                    ? rawChunk
                    : Buffer.from(rawChunk);

                received += chunk.length;

                if (received > work.length) {
                    throw new BadRequestException(
                        'Chunk exceeds requested length',
                    );
                }

                if (state.stream.destroyed) {
                    throw new Error('Receiver disconnected');
                }

                // Write directly to the receiver stream.
                // Stop reading the incoming request when the
                // receiver cannot accept more bytes.
                if (!state.stream.write(chunk)) {
                    await this.waitForDrain(state.stream);
                }
            }

            if (received !== work.length) {
                throw new BadRequestException(
                    `Incomplete chunk: expected ${work.length}, received ${received}`,
                );
            }

            state.offset += received;

            this.requests.delete(requestId);
            state.inFlight = undefined;

            if (state.offset >= state.fileSize) {
                state.closed = true;
                state.stream.end();

                this.deliveries.delete(state.deliveryId);
                return;
            }

            // Only request the next chunk after this one
            // has been successfully forwarded.
            this.enqueueNextChunk(state);
        } catch (error) {
            this.requests.delete(requestId);
            this.cleanupDelivery(state);

            if (!state.stream.destroyed) {
                state.stream.destroy(
                    error instanceof Error ? error : new Error(String(error)),
                );
            }

            throw error;
        }
    }

    /**
     * Cancels one receiver's independent delivery.
     */
    cancelDelivery(deliveryId: string): void {
        const state = this.deliveries.get(deliveryId);

        if (!state) return;

        this.cleanupDelivery(state);

        if (!state.stream.destroyed) {
            state.stream.destroy(new Error('Delivery cancelled'));
        }
    }

    /**
     * Invalidates the sender session and all its receivers.
     */
    closeSession(sessionId: string): void {
        this.closedSessions.add(sessionId);

        for (const state of this.deliveries.values()) {
            if (state.sessionId !== sessionId) continue;

            this.cleanupDelivery(state);

            if (!state.stream.destroyed) {
                state.stream.destroy(
                    new Error('Sender session terminated'),
                );
            }
        }

        const queue = this.queues.get(sessionId);

        if (queue) {
            queue.pending = [];

            for (const waiter of queue.waiters) {
                waiter(null);
            }

            queue.waiters = [];
        }
    }

    private enqueueNextChunk(state: DeliveryState): void {
        if (
            state.closed ||
            this.closedSessions.has(state.sessionId) ||
            state.offset >= state.fileSize
        ) {
            return;
        }

        if (state.inFlight) {
            throw new ConflictException(
                'A chunk request is already in progress',
            );
        }

        const work: ChunkWork = {
            requestId: randomUUID(),
            deliveryId: state.deliveryId,
            fileId: state.fileId,
            offset: state.offset,
            length: Math.min(
                state.chunkSize,
                state.fileSize - state.offset,
            ),
        };

        state.inFlight = work;

        this.requests.set(work.requestId, state);

        const queue = this.getQueue(state.sessionId);

        const waiter = queue.waiters.shift();

        if (waiter) {
            waiter(work);
        } else {
            queue.pending.push(work);
        }
    }

    private getQueue(sessionId: string): WorkQueue {
        let queue = this.queues.get(sessionId);

        if (!queue) {
            queue = {
                pending: [],
                waiters: [],
            };

            this.queues.set(sessionId, queue);
        }

        return queue;
    }

    private async waitForDrain(stream: PassThrough): Promise<void> {
        await new Promise<void>((resolve, reject) => {
            const cleanup = () => {
                stream.off('drain', onDrain);
                stream.off('close', onClose);
                stream.off('error', onError);
            };

            const onDrain = () => {
                cleanup();
                resolve();
            };

            const onClose = () => {
                cleanup();
                reject(new Error('Receiver stream closed'));
            };

            const onError = (error: Error) => {
                cleanup();
                reject(error);
            };

            stream.once('drain', onDrain);
            stream.once('close', onClose);
            stream.once('error', onError);

            // Avoid missing a drain/close event between write()
            // returning false and listener registration.
            if (stream.destroyed) {
                cleanup();
                reject(new Error('Receiver stream destroyed'));
            }
        });
    }

    private cleanupDelivery(state: DeliveryState): void {
        if (state.closed) return;

        state.closed = true;

        this.deliveries.delete(state.deliveryId);

        if (state.inFlight) {
            this.requests.delete(state.inFlight.requestId);
            state.inFlight = undefined;
        }
    }
}
