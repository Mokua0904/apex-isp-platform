import { registerAs } from '@nestjs/config';

const DEV_SECRET = 'apex-isp-dev-secret-change-me';

const toInt = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

export default registerAs('auth', () => {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const jwtSecret = process.env.JWT_SECRET || DEV_SECRET;

  if (nodeEnv === 'production' && jwtSecret === DEV_SECRET) {
    throw new Error(
      'JWT_SECRET must be set to a strong value in production (cannot use the default).',
    );
  }

  return {
    jwtSecret,
    // Access tokens short-lived; refresh tokens handle renewal (AuthService).
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '1h',
    refreshTokenExpiresIn: process.env.REFRESH_TOKEN_EXPIRES_IN || '7d',
    bcryptRounds: toInt(process.env.BCRYPT_ROUNDS, 12),
    sessionTimeout: toInt(process.env.SESSION_TIMEOUT, 3600),
    maxLoginAttempts: toInt(process.env.MAX_LOGIN_ATTEMPTS, 5),
    lockoutDuration: toInt(process.env.LOCKOUT_DURATION, 900),
  };
});