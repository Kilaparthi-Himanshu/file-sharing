import { Module } from "@nestjs/common";

import { SessionsModule } from "./sessions/sessions.module";
import { ParticipantsModule } from "./participants/participants.module";
import { TransfersController } from "./transfers.controller";
import { TransfersService } from "./transfers.service";
import { FilesModule } from "./files/files.module";
import { DeliveriesModule } from './deliveries/deliveries.module';
import { StreamConnectionsModule } from './stream-connections/stream-connections.module';
import { SpoolModule } from './spool/spool.module';
import { FileUploadController } from './files/file-upload.controller';
import { FileDownloadService } from "./files/file-download.service";
import { FileDownloadController } from "./files/file-download.controller";
import { ChunkBrokerService } from './chunk-broker/chunk-broker.service';
import { ChunkBrokerController } from './chunk-broker/chunk-broker.controller';

@Module({
    imports: [
        SessionsModule,
        ParticipantsModule,
        FilesModule,
        DeliveriesModule,
        StreamConnectionsModule,
        SpoolModule,
    ],
    controllers: [
        TransfersController,
        FileUploadController,
        FileDownloadController,
        ChunkBrokerController,
    ],
    providers: [
        TransfersService,
        FileDownloadService,
        ChunkBrokerService,
    ],
    exports: [
        TransfersService,
        StreamConnectionsModule,
    ],
})
export class TransfersModule {}
