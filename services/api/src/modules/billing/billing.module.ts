import { Module }  from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Invoice } from './entities/invoice.entity';
import { BillingAudit } from './billing-audit.entity';
import { BillingService } from './billing.service';
import { BillingController } from './billing.controller';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Invoice, BillingAudit]),
    SubscriptionsModule,
  ],
  controllers:[BillingController],
  providers:[BillingService],
  exports: [BillingService],
})
export class BillingModule {}