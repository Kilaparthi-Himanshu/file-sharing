import { Module } from "@nestjs/common";
import { InMemoryFilesRepository } from "./in-memory-files.repository";
import { FILES_REPOSITORY } from "./files.repository";
import { SessionsModule } from "../sessions/sessions.module";
import { ParticipantsModule } from "../participants/participants.module";
import { FilesService } from "./files.service";
import { SpoolModule } from '../spool/spool.module';
import { FileUploadService } from './file-upload.service';
import { FilesController } from './files.controller';

@Module({
    imports: [
        SessionsModule,
        ParticipantsModule,
        SpoolModule,
    ],
    controllers: [
        FilesController,
    ],
    providers: [
        InMemoryFilesRepository,
        {
            provide: FILES_REPOSITORY,
            useExisting: InMemoryFilesRepository
        },
        FilesService,
        FileUploadService,
    ],
    exports: [
        FILES_REPOSITORY,
        FilesService,
        FileUploadService,
    ],
})
export class FilesModule {}
