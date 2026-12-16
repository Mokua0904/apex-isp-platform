import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NasController } from './nas.controller';
import { NasService } from './nas.service';
import { Nas } from './entities/nas.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Nas])],
  controllers: [NasController],
  providers: [NasService],
  exports: [NasService],
})
export class NasModule {}