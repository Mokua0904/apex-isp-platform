import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Subscription } from './entities/subscription.entity';
import { ServicePlan } from './entities/service-plan.entity';
import { SubscriptionsService } from './subscriptions.service';
import { SubscriptionsController } from './subscriptions.controller';
import { RadiusModule } from '../radius/radius.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Subscription, ServicePlan]),
    RadiusModule, // Need this to suspend/activate users on MikroTik
  ],
  controllers: [SubscriptionsController],
  providers: [SubscriptionsService],
  exports: [SubscriptionsService],
})
export class SubscriptionsModule {}