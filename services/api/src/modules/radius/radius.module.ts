import { Module } from '@nestjs/common';
import { RadiusServvice } from './radius.service';
import { RadiusController } from './radius.controller';

@Module({
  controllers: [RadiusController],
  providers: [RadiusServvice],
  exports: [RadiusServvice],

})
export class RadiusModule {}