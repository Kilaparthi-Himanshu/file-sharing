import type { TransferEvent } from './transfer-events';

export interface TransferEventPublisher {
    publish(event: TransferEvent): Promise<void>;
}

export const TRANSFER_EVENT_PUBLISHER = Symbol(
    'TRANSFER_EVENT_PUBLISHER',
);
