import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { HttpModule } from '@nestjs/axios';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';
import { Setting } from './entities/setting.entity';
import { NotificationOutcome } from './entities/notification-outcome.entity';
import { SystemSetting } from '../system/entities/system-setting.entity';
import { NasModule } from '../nas/nas.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Setting, NotificationOutcome, SystemSetting]),
    HttpModule,
    NasModule,
  ],
  controllers: [SettingsController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}