import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';

import { AppController } from './app.controller';
import { AppService } from './app.service';

import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { CustomersModule } from './modules/customers/customers.module';
import { SubscriptionsModule } from './modules/subscriptions/subscriptions.module';
import { BillingModule } from './modules/billing/billing.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { RadiusModule } from './modules/radius/radius.module';
import { NasModule } from './modules/nas/nas.module';
import { TicketsModule } from './modules/tickets/tickets.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { NocModule } from './modules/noc/noc.module';
import { SystemModule } from './modules/system/system.module';
import { SettingsModule } from './modules/settings/settings.module';
import { ReportsModule } from './modules/reports/reports.module';

import databaseConfig from './config/database.config';
import authConfig from './config/auth.config';
import redisConfig from './config/redis.config';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [databaseConfig, authConfig, redisConfig],
    }),

    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const nodeEnv =
          configService.get<string>('NODE_ENV') ||
          process.env.NODE_ENV ||
          'development';

        const syncOverride = configService.get<string>('DATABASE_SYNCHRONIZE');
        const synchronize =
          syncOverride !== undefined && syncOverride !== ''
            ? String(syncOverride).toLowerCase() === 'true'
            : nodeEnv === 'development';

        return {
          type: 'mysql' as const,
          host: configService.get<string>('database.host'),
          port: Number(configService.get<number>('database.port') || 3306),
          username: configService.get<string>('database.username'),
          password: configService.get<string>('database.password'),
          database: configService.get<string>('database.name'),
          autoLoadEntities: true,
          synchronize,
          charset: 'utf8mb4',
        };
      },
    }),

    ThrottlerModule.forRoot([
      {
        // @nestjs/throttler v5+ uses milliseconds. If package.json has v4, set THROTTLE_TTL_MS=60.
        ttl: Number(process.env.THROTTLE_TTL_MS || 60000),
        limit: Number(process.env.THROTTLE_LIMIT || 300),
      },
    ]),

    AuthModule,
    UsersModule,
    CustomersModule,
    SubscriptionsModule,
    BillingModule,
    PaymentsModule,
    RadiusModule,
    NasModule,
    TicketsModule,
    NotificationsModule,
    NocModule,
    SystemModule,
    SettingsModule,
    ReportsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}