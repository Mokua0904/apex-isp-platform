import { registerAs } from '@nestjs/config';

const toInt = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

export default registerAs('database', () => ({
  host: process.env.DB_HOST || 'mysql',
  port: toInt(process.env.DB_PORT, 3306),
  username: process.env.DB_USER || 'apex',
  password: process.env.DB_PASSWORD || 'apex123',
  name: process.env.DB_NAME || 'apex_isp',
  charset: process.env.DB_CHARSET || 'utf8mb4',
  // Store timestamps in UTC; display Africa/Nairobi in the UI.
  timezone: process.env.DB_TIMEZONE || 'Z',
}));