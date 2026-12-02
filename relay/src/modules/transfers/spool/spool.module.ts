import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { SpoolService } from './spool.service';

@Module({
    imports: [ConfigModule],
    providers: [SpoolService],
    exports: [SpoolService],
})
export class SpoolModule {}
