import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, LessThan } from 'typeorm';
import { createHash, randomBytes } from 'crypto';
import * as bcrypt from 'bcrypt';

import { UsersService } from '../users/users.service';
import { User } from '../users/entities/user.entity';
import { RefreshToken } from './entities/refresh-token.entity';
import { PasswordResetToken } from './entities/password-reset-token.entity';

interface LoginContext {
  ip?: string;
  userAgent?: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  // In-memory lockout for admin/staff login (single API instance)
  private readonly loginAttempts = new Map<
    string,
    { count: number; lockedUntil?: number }
  >();
  private get maxAttempts(): number {
  return Number(this.configService.get('auth.maxLoginAttempts') || 5);
}
private get lockMinutes(): number {
  return Math.ceil(Number(this.configService.get('auth.lockoutDuration') || 900) / 60);
}
private get bcryptRounds(): number {
  return Number(this.configService.get('auth.bcryptRounds') || 12);
}

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    @InjectRepository(RefreshToken)
    private readonly refreshRepo: Repository<RefreshToken>,
    @InjectRepository(PasswordResetToken)
    private readonly resetRepo: Repository<PasswordResetToken>,
  ) {}

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private refreshTtlDays(): number {
    const raw =
      this.configService.get<string>('auth.refreshTokenExpiresIn') ||
      process.env.REFRESH_TOKEN_EXPIRES_IN ||
      '7d';
    const match = String(raw).match(/^(\d+)([dhm])?$/i);
    if (!match) return 7;
    const value = Number(match[1]);
    const unit = (match[2] || 'd').toLowerCase();
    if (unit === 'h') return value / 24;
    if (unit === 'm') return value / (24 * 60);
    return value;
  }

  private accessTtlSeconds(): number {
    const raw =
      this.configService.get<string>('auth.jwtExpiresIn') ||
      process.env.JWT_EXPIRES_IN ||
      '15m';
    const match = String(raw).match(/^(\d+)([smhd])?$/i);
    if (!match) return 900;
    const value = Number(match[1]);
    const unit = (match[2] || 's').toLowerCase();
    if (unit === 'm') return value * 60;
    if (unit === 'h') return value * 3600;
    if (unit === 'd') return value * 86400;
    return value;
  }

  // ==================== LOGIN LOCKOUT ====================

  private checkLocked(identifier: string) {
    const entry = this.loginAttempts.get(identifier);
    if (entry?.lockedUntil && entry.lockedUntil > Date.now()) {
      const mins = Math.ceil((entry.lockedUntil - Date.now()) / 60000);
      throw new UnauthorizedException(
        `Too many failed login attempts. Try again in ${mins} minute(s).`,
      );
    }
  }

  private recordFailedAttempt(identifier: string) {
    const entry = this.loginAttempts.get(identifier) || { count: 0 };
    entry.count += 1;
    if (entry.count >= this.maxAttempts) {
      entry.lockedUntil = Date.now() + this.lockMinutes * 60000;
      entry.count = 0;
    }
    this.loginAttempts.set(identifier, entry);
  }

  private clearAttempts(identifier: string) {
    this.loginAttempts.delete(identifier);
  }

  // ==================== VALIDATION ====================

  async validateUser(email: string, password: string): Promise<User | null> {
    const identifier = String(email || '').toLowerCase().trim();
    if (!identifier || !password) return null;

    this.checkLocked(identifier);

    const user = await this.usersService.validateUser(identifier, password);
    if (!user) {
      this.recordFailedAttempt(identifier);
      return null;
    }

    if (!user.isActive) {
      throw new UnauthorizedException('Account is disabled');
    }

    this.clearAttempts(identifier);
    return user;
  }

  async validateToken(payload: any): Promise<User> {
    if (!payload?.sub || payload.type === 'refresh') {
      throw new UnauthorizedException('Invalid token');
    }
    const user = await this.usersService.findById(payload.sub);
    if (!user || !user.isActive) {
      throw new UnauthorizedException('Invalid token');
    }
    return user;
  }

  // ==================== TOKEN ISSUANCE ====================

  private async issueTokens(user: User, context?: LoginContext) {
    const roles = user.roles?.map((role) => role.name) || [];
    const permissions = user.getAllPermissions();

    const accessPayload = {
      sub: user.id,
      email: user.email,
      roles,
      permissions,
      type: 'access',
    };

    const accessToken = this.jwtService.sign(accessPayload, {
      expiresIn: this.accessTtlSeconds(),
    });

    const rawRefresh = randomBytes(48).toString('hex');
    const tokenHash = this.hashToken(rawRefresh);
    const expiresAt = new Date(
      Date.now() + this.refreshTtlDays() * 24 * 60 * 60 * 1000,
    );

    await this.refreshRepo.save(
      this.refreshRepo.create({
        userId: user.id,
        tokenHash,
        expiresAt,
        ip: context?.ip || null,
        userAgent: context?.userAgent || null,
      }),
    );

    return {
      access_token: accessToken,
      refresh_token: rawRefresh,
      expires_in: this.accessTtlSeconds(),
      token_type: 'Bearer',
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        roles,
        permissions,
      },
    };
  }

  async login(user: User, context?: LoginContext) {
    await this.usersService.updateLastLogin(user.id);
    return this.issueTokens(user, context);
  }

  async refresh(refreshToken: string, context?: LoginContext) {
    if (!refreshToken) {
      throw new BadRequestException('refresh_token is required');
    }

    const tokenHash = this.hashToken(refreshToken);
    const existing = await this.refreshRepo.findOne({ where: { tokenHash } });

    if (
      !existing ||
      existing.revokedAt ||
      new Date(existing.expiresAt).getTime() <= Date.now()
    ) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const user = await this.usersService.findById(existing.userId);
    if (!user || !user.isActive) {
      throw new UnauthorizedException('Account is unavailable');
    }

    // Rotate: revoke old, issue new
    const newRaw = randomBytes(48).toString('hex');
    const newHash = this.hashToken(newRaw);

    existing.revokedAt = new Date();
    existing.replacedByHash = newHash;
    await this.refreshRepo.save(existing);

    const newExpiresAt = new Date(
      Date.now() + this.refreshTtlDays() * 24 * 60 * 60 * 1000,
    );
    await this.refreshRepo.save(
      this.refreshRepo.create({
        userId: user.id,
        tokenHash: newHash,
        expiresAt: newExpiresAt,
        ip: context?.ip || existing.ip || null,
        userAgent: context?.userAgent || existing.userAgent || null,
      }),
    );

    const roles = user.roles?.map((role) => role.name) || [];
    const permissions = user.getAllPermissions();

    const accessToken = this.jwtService.sign(
      {
        sub: user.id,
        email: user.email,
        roles,
        permissions,
        type: 'access',
      },
      { expiresIn: this.accessTtlSeconds() },
    );

    return {
      access_token: accessToken,
      refresh_token: newRaw,
      expires_in: this.accessTtlSeconds(),
      token_type: 'Bearer',
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        roles,
        permissions,
      },
    };
  }

  async logout(refreshToken?: string) {
    if (refreshToken) {
      const tokenHash = this.hashToken(refreshToken);
      const existing = await this.refreshRepo.findOne({ where: { tokenHash } });
      if (existing && !existing.revokedAt) {
        existing.revokedAt = new Date();
        await this.refreshRepo.save(existing);
      }
    }
    return { message: 'Logout successful' };
  }

  async logoutAll(userId: number) {
    await this.refreshRepo.update(
      { userId, revokedAt: null as any },
      { revokedAt: new Date() },
    );
    return { message: 'All sessions revoked' };
  }

  // ==================== PASSWORD RECOVERY ====================

  async forgotPassword(email: string) {
    const normalized = String(email || '').toLowerCase().trim();
    const genericResponse = {
      success: true,
      message:
        'If the email exists, a password reset code has been generated and sent to the registered contact.',
    };

    if (!normalized) return genericResponse;

    const user = await (this.usersService as any).findByEmail(normalized);
    if (!user || !user.isActive) return genericResponse;

    // Invalidate previous unused tokens for this user
    await this.resetRepo.update(
      { userId: user.id, usedAt: null as any },
      { usedAt: new Date() },
    );

    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(rawToken);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 mins

    await this.resetRepo.save(
      this.resetRepo.create({ userId: user.id, tokenHash, expiresAt }),
    );

    this.logger.warn(
      `Password reset requested for ${normalized}. Token expires at ${expiresAt.toISOString()}.`,
    );

    const isProd = (process.env.NODE_ENV || 'development') === 'production';
    return {
      ...genericResponse,
      ...(isProd ? {} : { devResetToken: rawToken }),
    };
  }

  async resetPassword(token: string, newPassword: string) {
    if (!token || !newPassword) {
      throw new BadRequestException('token and newPassword are required');
    }
    if (String(newPassword).length < 8) {
      throw new BadRequestException('Password must be at least 8 characters');
    }

    const tokenHash = this.hashToken(token);
    const record = await this.resetRepo.findOne({ where: { tokenHash } });

    if (
      !record ||
      record.usedAt ||
      new Date(record.expiresAt).getTime() <= Date.now()
    ) {
      throw new BadRequestException('Invalid or expired reset token');
    }

    const user = await this.usersService.findById(record.userId);
    if (!user || !user.isActive) {
      throw new BadRequestException('Invalid reset request');
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    await (this.usersService as any).updatePassword(user.id, hashed);

    record.usedAt = new Date();
    await this.resetRepo.save(record);

    // Revoke all existing sessions after password reset
    await this.logoutAll(user.id);

    return { success: true, message: 'Password reset successful. Please log in.' };
  }

  async changePassword(userId: number, currentPassword: string, newPassword: string) {
    if (!currentPassword || !newPassword) {
      throw new BadRequestException('currentPassword and newPassword are required');
    }
    if (String(newPassword).length < 8) {
      throw new BadRequestException('New password must be at least 8 characters');
    }

    const user = await this.usersService.findById(userId);
    if (!user || !user.isActive) {
      throw new UnauthorizedException('Invalid user');
    }

    const valid = await this.usersService.validateUser(user.email, currentPassword);
    if (!valid) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    await (this.usersService as any).updatePassword(user.id, hashed);
    await this.logoutAll(user.id);

    return { success: true, message: 'Password changed successfully. Please log in again.' };
  }

  async cleanupExpiredTokens() {
    const now = new Date();
    const deletedRefresh = await this.refreshRepo.delete({
      expiresAt: LessThan(now),
    });
    const deletedReset = await this.resetRepo.delete({
      expiresAt: LessThan(now),
    });
    return {
      deletedRefreshTokens: deletedRefresh.affected || 0,
      deletedResetTokens: deletedReset.affected || 0,
    };
  }
}