import { registerAs } from '@nestjs/config';
import { registerAs } from '@nestjs/config';

const toInt = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

export default registerAs('redis', () => ({
  host: process.env.REDIS_HOST || 'redis',
  port: toInt(process.env.REDIS_PORT, 6379),
  password: process.env.REDIS_PASSWORD || '',
  db: toInt(process.env.REDIS_DB, 0),
  ttl: toInt(process.env.REDIS_TTL, 3600),
  connectTimeout: toInt(process.env.REDIS_CONNECT_TIMEOUT_MS, 5000),
  maxRetriesPerRequest: toInt(process.env.REDIS_MAX_RETRIES, 3),
  retryDelayOnFailover: toInt(process.env.REDIS_RETRY_DELAY_MS, 100),
  enableReadyCheck: true,
  lazyConnect: String(process.env.REDIS_LAZY_CONNECT ?? 'true').toLowerCase() === 'true',
}));