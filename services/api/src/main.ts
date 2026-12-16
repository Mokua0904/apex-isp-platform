import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import helmet from 'helmet';
import * as compression from 'compression';

import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const configService = app.get(ConfigService);
  const logger = new Logger('Bootstrap');

  const nodeEnv =
    configService.get<string>('NODE_ENV') || process.env.NODE_ENV || 'development';

  // Security middleware — keep Helmet on, but avoid CSP blocking Swagger UI in dev
  app.use(
    helmet(
      nodeEnv === 'production'
        ? {}
        : { contentSecurityPolicy: false },
    ),
  );
  app.use(compression());

  // Behind Nginx in Docker: trust first proxy so req.ip / throttler see the real client
  const httpInstance: any = app.getHttpAdapter().getInstance();
  if (httpInstance && typeof httpInstance.set === 'function') {
    httpInstance.set('trust proxy', 1);
  }

  // CORS: wildcard + credentials is invalid in browsers.
  // - explicit list => allow those origins
  // - unset or '*' => reflect request origin (works with localhost:3000/3001 + credentials)
  const corsRaw =
    configService.get<string>('CORS_ORIGINS') ||
    process.env.CORS_ORIGINS ||
    '';
  const configuredOrigins = corsRaw
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const allowAllOrigins =
    configuredOrigins.length === 0 || configuredOrigins.includes('*');

  app.enableCors({
    origin: allowAllOrigins ? true : configuredOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
    optionsSuccessStatus: 200,
  });

  // Global validation
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  // API prefix — keep /health unprefixed for Docker/Nginx/monitoring probes
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });

  // Swagger (non-production only)
  if (nodeEnv !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('Apex ISP Platform API')
      .setDescription(
        'ISP management platform for Kenyan operators: customers, zones, M-Pesa payments, billing (16% VAT), RADIUS/MikroTik, tickets, NOC and NAT/SNAT tracing.',
      )
      .setVersion(process.env.APP_VERSION || '1.0.0')
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          name: 'JWT',
          description: 'Enter JWT token',
          in: 'header',
        },
        'JWT-auth',
      )
      .addTag('Authentication', 'User authentication, refresh and password recovery')
      .addTag('Users', 'Staff/admin users')
      .addTag('Roles', 'Roles and hierarchy')
      .addTag('Permissions', 'Granular permissions')
      .addTag('Customers', 'Customer and zone-wise management')
      .addTag('Subscriptions', 'Plans, renewals and expiry')
      .addTag('Billing', 'Invoices, VAT, collections and audits')
      .addTag('Payments', 'M-Pesa STK Push and callbacks')
      .addTag('Tickets', 'Support tickets, assignment and SLA')
      .addTag('Notifications', 'SMS notices and delivery outcomes')
      .addTag('NAS', 'MikroTik/NAS devices and health')
      .addTag('NOC', 'Network operations, NAT/SNAT logs and connection status')
      .addTag('RADIUS', 'RADIUS activation/suspension')
      .addTag('Reports', 'Analytics and reporting')
      .addTag('System', 'Zones, settings and system info')
      .build();

    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document, {
      swaggerOptions: {
        persistAuthorization: true,
      },
    });
  }

  // Graceful shutdown for Docker stops/restarts
  app.enableShutdownHooks();

  const port = Number(configService.get<string>('PORT') || process.env.PORT || 4000);
  await app.listen(port);

  logger.log(`🚀 Apex ISP Platform API running on http://localhost:${port}`);
  logger.log(`🩺 Health check: http://localhost:${port}/health`);
  logger.log(`📚 API base: http://localhost:${port}/api/v1`);
  if (nodeEnv !== 'production') {
    logger.log(`📖 Swagger docs: http://localhost:${port}/api/docs`);
  }
  logger.log(
    `🌍 Environment: ${nodeEnv} | CORS: ${
      allowAllOrigins ? 'reflect-origin (all)' : configuredOrigins.join(', ')
    }`,
  );
}

bootstrap().catch((error) => {
  console.error('Failed to start Apex ISP API:', error);
  process.exit(1);
});