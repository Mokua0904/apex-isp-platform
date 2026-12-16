import {
  Injectable,
  NotFoundException,
  BadRequestException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';

import { Customer } from './entities/customer.entity';
import { RadiusService } from '../radius/radius.service';
import { Subscription } from '../subscriptions/entities/subscription.entity';
import { ServicePlan } from '../subscriptions/entities/service-plan.entity';
import { NocService } from '../noc/noc.service';

@Injectable()
export class CustomersService {
  constructor(
    @InjectRepository(Customer)
    private readonly customerRepo: Repository<Customer>,
    @InjectRepository(Subscription)
    private readonly subscriptionRepo: Repository<Subscription>,
    @InjectRepository(ServicePlan)
    private readonly planRepo: Repository<ServicePlan>,
    private readonly radiusService: RadiusService,
    private readonly nocService: NocService,
    private readonly jwtService: JwtService,
  ) {}

  private sanitize(customer: Customer) {
    const {
      passwordHash,
      resetTokenHash,
      resetTokenExpiresAt,
      ...safe
    } = customer as any;
    return safe;
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private async findByIdentifier(identifier: string, withPassword = false) {
    const raw = String(identifier || '').trim();
    if (!raw) return null;

    const qb = this.customerRepo
      .createQueryBuilder('c')
      .where(
        'LOWER(c.email) = :lower OR c.phone = :raw OR c.mpesaPhone = :raw OR c.pppoeUsername = :raw OR c.customerCode = :raw',
        { lower: raw.toLowerCase(), raw },
      );

    if (withPassword) qb.addSelect('c.passwordHash');
    return qb.getOne();
  }

  private async findByIdWithPassword(id: number) {
    return this.customerRepo
      .createQueryBuilder('c')
      .addSelect('c.passwordHash')
      .where('c.id = :id', { id })
      .getOne();
  }

  // ==================== ADMIN CRUD ====================

  async findAll(query: any) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 10;
    const skip = (page - 1) * limit;

    const qb = this.customerRepo
      .createQueryBuilder('c')
      .orderBy('c.createdAt', 'DESC')
      .skip(skip)
      .take(limit);

    if (query.zoneId) qb.andWhere('c.zoneId = :zoneId', { zoneId: Number(query.zoneId) });
    if (query.status) qb.andWhere('c.status = :status', { status: query.status });

    if (query.search) {
      const s = `%${String(query.search).trim().toLowerCase()}%`;
      qb.andWhere(
        '(LOWER(c.customerCode) LIKE :s OR LOWER(c.firstName) LIKE :s OR LOWER(c.lastName) LIKE :s OR LOWER(c.phone) LIKE :s OR LOWER(c.email) LIKE :s OR LOWER(c.pppoeUsername) LIKE :s)',
        { s },
      );
    }

    const [customers, total] = await qb.getManyAndCount();
    return { customers: customers.map((c) => this.sanitize(c)), total, page, limit };
  }

  async findOne(id: number) {
    const customer = await this.customerRepo.findOne({ where: { id } });
    if (!customer) throw new NotFoundException('Customer not found');
    return customer;
  }

  async create(customerData: any) {
    if (!customerData?.firstName || !customerData?.phone) {
      throw new BadRequestException('First name and phone number are required');
    }

    const { password, ...rest } = customerData;
    const customerCode =
      rest.customerCode || `APX-${Date.now().toString().slice(-6)}`;

    const entity = this.customerRepo.create({
      ...rest,
      customerCode,
      mpesaPhone: rest.mpesaPhone || rest.phone,
      status: rest.status || 'PENDING',
    });

    if (password) {
      entity.passwordHash = await bcrypt.hash(String(password), 12);
    }

    const saved = await this.customerRepo.save(entity);
    return this.sanitize(saved);
  }

  async update(id: number, updateData: any) {
    const customer = await this.findOne(id);
    const { password, passwordHash, ...rest } = updateData || {};
    Object.assign(customer, rest);

    if (password) {
      customer.passwordHash = await bcrypt.hash(String(password), 12);
    }

    const saved = await this.customerRepo.save(customer);
    return this.sanitize(saved);
  }

  async updateMe(customerId: number, dto: any) {
    const customer = await this.findOne(customerId);
    const allowed = ['email', 'phone', 'mpesaPhone', 'physicalAddress', 'gpsCoordinates'];
    for (const key of allowed) {
      if (dto?.[key] !== undefined) (customer as any)[key] = dto[key];
    }
    const saved = await this.customerRepo.save(customer);
    return this.sanitize(saved);
  }

  async remove(id: number) {
    const customer = await this.findOne(id);
    await this.customerRepo.remove(customer);
    return { success: true, message: 'Customer deleted successfully' };
  }

  async suspend(id: number, reason?: string) {
    const customer = await this.findOne(id);

    if (customer.pppoeUsername) {
      await this.radiusService.suspendUser(customer.pppoeUsername);
    }

    customer.status = 'SUSPENDED';
    customer.networkStatus = 'OFFLINE';
    await this.customerRepo.save(customer);

    return {
      success: true,
      message: `Customer ${customer.customerCode} suspended`,
      reason: reason || 'Administrative action',
    };
  }

  async activate(id: number) {
    const customer = await this.findOne(id);

    if (customer.pppoeUsername) {
      await this.radiusService.activateUser(customer.pppoeUsername);
    }

    customer.status = 'ACTIVE';
    await this.customerRepo.save(customer);

    return {
      success: true,
      message: `Customer ${customer.customerCode} activated`,
    };
  }

  async getUsageStats(id: number) {
    const customer = await this.findOne(id);
    return {
      customerId: customer.id,
      pppoeUsername: customer.pppoeUsername,
      networkStatus: customer.networkStatus,
      status: customer.status,
      currentMonth: { download: '0 GB', upload: '0 GB', total: '0 GB' },
    };
  }

  // ==================== CUSTOMER PORTAL AUTH ====================

  async login(identifier: string, password: string) {
    if (!identifier || !password) {
      throw new BadRequestException('Identifier and password are required');
    }

    const customer = await this.findByIdentifier(identifier, true);
    if (!customer || !customer.passwordHash) {
      throw new UnauthorizedException('Invalid login details');
    }

    const valid = await bcrypt.compare(String(password), customer.passwordHash);
    if (!valid) throw new UnauthorizedException('Invalid login details');

    await this.customerRepo.update(customer.id, { lastLoginAt: new Date() });
    customer.lastLoginAt = new Date();

    const access_token = this.jwtService.sign(
      { sub: customer.id, typ: 'customer', code: customer.customerCode },
      { expiresIn: process.env.CUSTOMER_JWT_EXPIRES_IN || '7d' },
    );

    return {
      access_token,
      customer: this.sanitize(customer),
    };
  }

  async getSession(customerId: number) {
    const customer = await this.findOne(customerId);

    const subscription = await this.subscriptionRepo.findOne({
      where: { customerId },
      order: { id: 'DESC' },
    });

    let planName: string | undefined;
    if (subscription) {
      const plan = await this.planRepo.findOne({ where: { id: subscription.planId } });
      planName = plan?.name;
    }

    let connection: any = null;
    try {
      const conn = await this.nocService.getConnectionStatus({ customerId });
      const net = conn?.networkConfirmation;
      connection = {
        online: !!net?.online,
        ipAddress: net?.ipAddress ?? null,
        acctSessionId: net?.acctSessionId ?? null,
        sessionStart: net?.sessionStart ?? null,
        lastSeenAt: net?.lastSeenAt ?? null,
        usageGb: net?.usageGb ?? { download: 0, upload: 0, total: 0 },
      };
    } catch {
      connection = null;
    }

    return {
      customer: this.sanitize(customer),
      subscription: subscription
        ? {
            status: subscription.status,
            expiryDate: subscription.expiryDate,
            planId: subscription.planId,
            planName,
            dataUsedMb: subscription.dataUsedMb,
          }
        : null,
      connection,
    };
  }

  async forgotPassword(identifier: string) {
    const generic = {
      success: true,
      message:
        'If the account exists, a password reset code has been generated and sent to your registered contact.',
    };

    const customer = await this.findByIdentifier(identifier);
    if (!customer) return generic;

    const raw = randomBytes(32).toString('hex');
    const hash = this.hashToken(raw);

    await this.customerRepo.update(customer.id, {
      resetTokenHash: hash,
      resetTokenExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
    });

    const isProd = (process.env.NODE_ENV || 'development') === 'production';
    return { ...generic, ...(isProd ? {} : { devResetToken: raw }) };
  }

  async resetPassword(token: string, newPassword: string) {
    if (!token || !newPassword) {
      throw new BadRequestException('token and newPassword are required');
    }
    if (String(newPassword).length < 8) {
      throw new BadRequestException('Password must be at least 8 characters');
    }

    const hash = this.hashToken(token);
    const customer = await this.customerRepo
      .createQueryBuilder('c')
      .addSelect('c.resetTokenHash')
      .addSelect('c.resetTokenExpiresAt')
      .where('c.resetTokenHash = :hash', { hash })
      .getOne();

    if (
      !customer ||
      !customer.resetTokenExpiresAt ||
      new Date(customer.resetTokenExpiresAt).getTime() <= Date.now()
    ) {
      throw new BadRequestException('Invalid or expired reset token');
    }

    const passwordHash = await bcrypt.hash(String(newPassword), 12);

    await this.customerRepo.update(customer.id, {
      passwordHash,
      resetTokenHash: null as any,
      resetTokenExpiresAt: null as any,
    });

    return { success: true, message: 'Password reset successful. Please log in.' };
  }

  async changePassword(
    customerId: number,
    currentPassword: string,
    newPassword: string,
  ) {
    if (!currentPassword || !newPassword) {
      throw new BadRequestException('currentPassword and newPassword are required');
    }
    if (String(newPassword).length < 8) {
      throw new BadRequestException('New password must be at least 8 characters');
    }

    const customer = await this.findByIdWithPassword(customerId);
    if (!customer || !customer.passwordHash) {
      throw new UnauthorizedException('Invalid customer');
    }

    const valid = await bcrypt.compare(
      String(currentPassword),
      customer.passwordHash,
    );
    if (!valid) throw new UnauthorizedException('Current password is incorrect');

    const passwordHash = await bcrypt.hash(String(newPassword), 12);
    await this.customerRepo.update(customerId, {
      passwordHash,
      resetTokenHash: null as any,
      resetTokenExpiresAt: null as any,
    });

    return { success: true, message: 'Password changed successfully.' };
  }
}