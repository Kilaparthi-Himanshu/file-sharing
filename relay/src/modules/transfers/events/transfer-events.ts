
export interface TransferEventBase {
    sessionId: string;
    occurredAt: string;
}

export interface FileAnnouncedEvent extends TransferEventBase {
    type: 'file.announced';
    fileId: string;
    senderId: string;
    name: string;
    size: number;
    mimeType: string;
}

export interface FileAvailableEvent extends TransferEventBase {
    type: 'file.available';
    fileId: string;
    senderId: string;
}

export interface DeliveryStartedEvent extends TransferEventBase {
    type: 'delivery.started';
    fileId: string;
    deliveryId: string;
    receiverId: string;
}

export interface DeliveryProgressEvent extends TransferEventBase {
    type: 'delivery.progress';
    fileId: string;
    deliveryId: string;
    receiverId: string;
    bytesTransferred: number;
    totalBytes: number;
}

export interface DeliveryCompletedEvent extends TransferEventBase {
    type: 'delivery.completed';
    fileId: string;
    deliveryId: string;
    receiverId: string;
    bytesTransferred: number;
}

export interface DeliveryFailedEvent extends TransferEventBase {
    type: 'delivery.failed';
    fileId: string;
    deliveryId: string;
    receiverId: string;
    reason: string;
}

export type TransferEvent =
    | FileAnnouncedEvent
    | FileAvailableEvent
    | DeliveryStartedEvent
    | DeliveryProgressEvent
    | DeliveryCompletedEvent
    | DeliveryFailedEvent;
