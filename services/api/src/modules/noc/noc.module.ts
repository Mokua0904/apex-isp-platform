import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NocController } from './noc.controller';
import { NocService } from './noc.service';
import { NatLog } from './entities/nat-log.entity';
import { NatLogSource } from './entities/nat-log-source.entity';
import { Customer } from '../customers/entities/customer.entity';
import { Subscription } from '../subscriptions/entities/subscription.entity';
import { NasModule } from '../nas/nas.module';
import { SystemModule } from '../system/system.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([NatLog, NatLogSource, Customer, Subscription]),
    NasModule,
    SystemModule,
  ],
  controllers: [NocController],
  providers: [NocService],
  exports: [NocService],
})
export class NocModule {}