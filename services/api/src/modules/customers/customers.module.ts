import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';

import { CustomersController } from './customers.controller';
import { CustomersService } from './customers.service';
import { CustomerJwtGuard } from './customer-jwt.guard';
import { Customer } from './entities/customer.entity';

import { Subscription } from '../subscriptions/entities/subscription.entity';
import { ServicePlan } from '../subscriptions/entities/service-plan.entity';
import { RadiusModule } from '../radius/radius.module';
import { NocModule } from '../noc/noc.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Customer, Subscription, ServicePlan]),
    ConfigModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const baseSecret =
          configService.get<string>('auth.jwtSecret') ||
          process.env.JWT_SECRET ||
          'apex-isp-dev-secret-change-me';

        return {
          secret: process.env.CUSTOMER_JWT_SECRET || `${baseSecret}:customer`,
          signOptions: {
            expiresIn: process.env.CUSTOMER_JWT_EXPIRES_IN || '7d',
          },
        };
      },
    }),
    RadiusModule,
    NocModule,
  ],
  controllers: [CustomersController],
  providers: [CustomersService, CustomerJwtGuard],
  exports: [CustomersService, CustomerJwtGuard],
})
export class CustomersModule {}