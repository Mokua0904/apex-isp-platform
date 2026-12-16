import { Controller, Post, Body, Param } from '@nestjs/common';
import { SubscriptionsService } from './subscriptions.service';

@Controller('subscriptions')
export class SubscriptionsController {
  constructor(private readonly subscriptionsService: SubscriptionsService) {}

  // Endpoint to manually renew a customer
  @Post('renew/:customerId')
  async renew(@Param('customerId') customerId: string) {
    return this.subscriptionsService.renewSubscription(Number(customerId));
  }

  // Endpoint to trigger the expiry check manually (or via a Cron job)
  @Post('check-expiry')
  async checkExpiry() {
    return this.subscriptionsService.checkExpiredSubscriptions();
  }
}