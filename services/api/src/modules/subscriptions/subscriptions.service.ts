import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, LessThan } from 'typeorm';
import { Subscription } from './entities/subscription.entity';
import { ServicePlan } from './entities/service-plan.entity';
import { RadiusService } from '../radius/radius.service';

@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger(SubscriptionsService.name);

  constructor(
    @InjectRepository(Subscription)
    private subscriptionRepo: Repository<Subscription>,
    @InjectRepository(ServicePlan)
    private planRepo: Repository<ServicePlan>,
    private radiusService: RadiusService,
  ) {}

  // 1. Renew Subscription (Call this from PaymentsService when M-Pesa succeeds)
  async renewSubscription(customerId: number) {
    const subscription = await this.subscriptionRepo.findOne({ where: { customerId } });
    if (!subscription) throw new NotFoundException('Subscription not found');

    const plan = await this.planRepo.findOne({ where: { id: subscription.planId } });
    
    // Calculate new expiry date
    const now = new Date();
    const currentExpiry = subscription.expiryDate ? new Date(subscription.expiryDate) : now;
    const baseDate = currentExpiry > now ? currentExpiry : now; // If expired, start from today
    
    const newExpiry = new Date(baseDate);
    newExpiry.setDate(newExpiry.getDate() + (plan?.validityDays || 30));

    // Update DB
    subscription.expiryDate = newExpiry;
    subscription.status = 'ACTIVE';
    await this.subscriptionRepo.save(subscription);

    // Tell MikroTik to unblock them
    await this.radiusService.activateUser(subscription.username);

    this.logger.log(`Subscription renewed for ${subscription.username} until ${newExpiry}`);
    return { success: true, newExpiry };
  }

  // 2. Automated Expiry Check (Run this via a Cron Job daily or hourly)
  async checkExpiredSubscriptions() {
    this.logger.log('Running automated expiry check...');
    
    const now = new Date();
    
    // Find all active subscriptions where expiry date is in the past
    const expiredSubs = await this.subscriptionRepo.find({
      where: {
        status: 'ACTIVE',
        expiryDate: LessThan(now),
      },
    });

    for (const sub of expiredSubs) {
      this.logger.warn(`Subscription expired: ${sub.username}. Suspending...`);
      
      // Update DB
      sub.status = 'EXPIRED';
      await this.subscriptionRepo.save(sub);

      // Tell MikroTik to block them
      await this.radiusService.suspendUser(sub.username);
    }

    return { expiredCount: expiredSubs.length };
  }
}