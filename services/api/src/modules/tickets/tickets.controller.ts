import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Ticket } from './entities/ticket.entity';
import { TicketNote } from './entities/ticket-note.entity';
import { TicketsService } from './tickets.service';
import { TicketsController } from './tickets.controller';
import { NasModule } from '../nas/nas.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Ticket, TicketNote]),
    NasModule, // Checks router/outage health when diagnosing NO_INTERNET tickets
  ],
  controllers: [TicketsController],
  providers: [TicketsService],
  exports: [TicketsService],
})
export class TicketsModule {}