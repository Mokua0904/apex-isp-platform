import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import * as net from 'net';

interface DependencyStatus {
  status: 'up' | 'down';
  host?: string;
  port?: number;
  latencyMs?: number;
  error?: string;
}

@Injectable()
export class AppService {
  private readonly logger = new Logger(AppService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly dataSource: DataSource,
  ) {}

  getHello(): string {
    return 'Welcome to Apex ISP Platform API!';
  }

  private async checkTcp(
    host: string,
    port: number,
    timeoutMs = 1500,
  ): Promise<DependencyStatus> {
    const started = Date.now();
    return new Promise((resolve) => {
      const socket = new net.Socket();
      let settled = false;

      const finish = (up: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve({
          status: up ? 'up' : 'down',
          host,
          port,
          latencyMs: Date.now() - started,
          ...(error ? { error } : {}),
        });
      };

      socket.setTimeout(timeoutMs);
      socket.once('connect', () => finish(true));
      socket.once('timeout', () => finish(false, 'timeout'));
      socket.once('error', (err: any) =>
        finish(false, err?.code || err?.message || 'connection_error'),
      );

      socket.connect(port, host);
    });
  }

  private async checkDatabase(): Promise<DependencyStatus> {
    const started = Date.now();
    const host = this.configService.get<string>('database.host');
    const port = Number(this.configService.get<number>('database.port') || 3306);

    try {
      await this.dataSource.query('SELECT 1');
      return {
        status: 'up',
        host,
        port,
        latencyMs: Date.now() - started,
      };
    } catch (err: any) {
      const code = err?.code || err?.name || 'database_error';
      this.logger.warn(`Health DB check failed: ${code}`);
      return {
        status: 'down',
        host,
        port,
        latencyMs: Date.now() - started,
        error: String(code).slice(0, 120),
      };
    }
  }

  private async checkRedis(): Promise<DependencyStatus> {
    const host =
      this.configService.get<string>('redis.host') ||
      process.env.REDIS_HOST ||
      'redis';
    const port = Number(
      this.configService.get<number>('redis.port') ||
        process.env.REDIS_PORT ||
        6379,
    );
    return this.checkTcp(host, port);
  }

  private async checkFreeRadius(): Promise<DependencyStatus> {
    const host = process.env.FREERADIUS_HOST || 'freeradius';
    const port = Number(
      process.env.RADIUS_AUTH_PORT ||
        this.configService.get<number>('radius.authPort') ||
        1812,
    );
    return this.checkTcp(host, port);
  }

  async getHealth(): Promise<object> {
    const [database, redis, freeradius] = await Promise.all([
      this.checkDatabase(),
      this.checkRedis(),
      this.checkFreeRadius(),
    ]);

    const dependencies = { database, redis, freeradius };
    const anyDown = Object.values(dependencies).some((d) => d.status === 'down');

    const nodeEnv =
      this.configService.get<string>('NODE_ENV') ||
      process.env.NODE_ENV ||
      'development';

    return {
      status: anyDown ? 'degraded' : 'ok',
      timestamp: new Date().toISOString(),
      service: 'Apex ISP API',
      version: process.env.APP_VERSION || '1.0.0',
      environment: nodeEnv,
      uptimeSeconds: Math.floor(process.uptime()),
      dependencies,
    };
  }
}