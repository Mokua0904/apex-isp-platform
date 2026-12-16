import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { User } from './entities/user.entity';
import { Role } from './entities/role.entity';
import { Permission } from './entities/permission.entity';

const DEFAULT_PERMISSIONS = [
  { name: 'users.read', displayName: 'View Users' },
  { name: 'users.write', displayName: 'Manage Users' },
  { name: 'customers.read', displayName: 'View Customers' },
  { name: 'customers.write', displayName: 'Manage Customers' },
  { name: 'billing.read', displayName: 'View Billing' },
  { name: 'billing.write', displayName: 'Manage Billing' },
  { name: 'collections.write', displayName: 'Record Collections' },
  { name: 'tickets.read', displayName: 'View Tickets' },
  { name: 'tickets.write', displayName: 'Manage Tickets' },
  { name: 'network.read', displayName: 'View Network/NOC' },
  { name: 'network.write', displayName: 'Manage Network/NOC' },
  { name: 'reports.read', displayName: 'View Reports' },
  { name: 'settings.write', displayName: 'Manage Settings' },
];

const DEFAULT_ROLES = [
  {
    name: 'ADMIN',
    displayName: 'Administrator',
    permissions: DEFAULT_PERMISSIONS.map((p) => p.name),
  },
  {
    name: 'MANAGER',
    displayName: 'Manager',
    permissions: [
      'users.read',
      'customers.read',
      'customers.write',
      'billing.read',
      'billing.write',
      'collections.write',
      'tickets.read',
      'tickets.write',
      'network.read',
      'reports.read',
    ],
  },
  {
    name: 'STAFF',
    displayName: 'Staff',
    permissions: [
      'customers.read',
      'customers.write',
      'billing.read',
      'collections.write',
      'tickets.read',
      'tickets.write',
    ],
  },
  {
    name: 'COLLECTOR',
    displayName: 'Collector',
    permissions: ['customers.read', 'billing.read', 'collections.write'],
  },
  {
    name: 'NOC',
    displayName: 'NOC',
    permissions: [
      'network.read',
      'network.write',
      'tickets.read',
      'tickets.write',
      'reports.read',
    ],
  },
  {
    name: 'CUSTOMER',
    displayName: 'Customer',
    permissions: [],
  },
];

@Injectable()
export class UsersService implements OnApplicationBootstrap {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,
    @InjectRepository(Permission)
    private readonly permissionRepository: Repository<Permission>,
  ) {}

  async onApplicationBootstrap() {
    try {
      await this.seedDefaultRolesAndAdmin();
    } catch (err: any) {
      this.logger.error(`Default role/user seed failed: ${err?.message || err}`);
    }
  }

  private async seedDefaultRolesAndAdmin() {
    const permissionMap = new Map<string, Permission>();

    for (const def of DEFAULT_PERMISSIONS) {
      let perm = await this.permissionRepository.findOne({
        where: { name: def.name },
      });
      if (!perm) {
        perm = await this.permissionRepository.save(
          this.permissionRepository.create({
            name: def.name,
            displayName: def.displayName,
          }),
        );
      }
      permissionMap.set(def.name, perm);
    }

    for (const def of DEFAULT_ROLES) {
      const desiredPermissions = def.permissions
        .map((name) => permissionMap.get(name))
        .filter(Boolean) as Permission[];

      let role = await this.roleRepository.findOne({
        where: { name: def.name },
        relations: ['permissions'],
      });

      if (!role) {
        role = this.roleRepository.create({
          name: def.name,
          displayName: def.displayName,
          isSystem: true,
          permissions: desiredPermissions,
        });
        await this.roleRepository.save(role);
        continue;
      }

      if (def.name === 'ADMIN') {
        const existingNames = new Set((role.permissions || []).map((p) => p.name));
        const missing = desiredPermissions.filter((p) => !existingNames.has(p.name));
        if (missing.length) {
          role.permissions = [...(role.permissions || []), ...missing];
          await this.roleRepository.save(role);
        }
      } else if ((role.permissions || []).length === 0 && desiredPermissions.length) {
        role.permissions = desiredPermissions;
        await this.roleRepository.save(role);
      }
    }

    const totalUsers = await this.userRepository.count();
    const envEmail = (process.env.SEED_ADMIN_EMAIL || '').trim().toLowerCase();
    const envPassword = process.env.SEED_ADMIN_PASSWORD || '';

    const email = envEmail || (totalUsers === 0 ? 'admin@apexisp.co.ke' : '');
    const password = envPassword || (totalUsers === 0 ? 'ChangeMe123!' : '');

    if (email && password) {
      const existing = await this.userRepository.findOne({ where: { email } });
      if (!existing) {
        const adminRole = await this.roleRepository.findOne({
          where: { name: 'ADMIN' },
          relations: ['permissions'],
        });

        const admin = this.userRepository.create({
          email,
          password,
          firstName: 'Apex',
          lastName: 'Admin',
          isActive: true,
          roles: adminRole ? [adminRole] : [],
        });

        await this.userRepository.save(admin);
        this.logger.warn(`Seeded admin user ${email}. Change the password after login.`);
      }
    }
  }

  async findAll(query?: any): Promise<User[]> {
    const qb = this.userRepository
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.roles', 'role')
      .leftJoinAndSelect('role.permissions', 'permission')
      .orderBy('user.createdAt', 'DESC');

    if (query?.isActive !== undefined && query.isActive !== '') {
      const isActive =
        query.isActive === true ||
        query.isActive === 'true' ||
        query.isActive === '1';
      qb.andWhere('user.isActive = :isActive', { isActive });
    }

    if (query?.role) {
      qb.andWhere('UPPER(role.name) = :role', {
        role: String(query.role).trim().toUpperCase(),
      });
    }

    if (query?.search) {
      const s = `%${String(query.search).trim().toLowerCase()}%`;
      qb.andWhere(
        '(LOWER(user.email) LIKE :s OR LOWER(user.firstName) LIKE :s OR LOWER(user.lastName) LIKE :s)',
        { s },
      );
    }

    return qb.getMany();
  }

  async findById(id: number): Promise<User> {
    const user = await this.userRepository.findOne({
      where: { id },
      relations: ['roles', 'roles.permissions'],
    });

    if (!user) {
      throw new NotFoundException(`User with ID ${id} not found`);
    }

    return user;
  }

  async findByEmail(email: string): Promise<User | null> {
    const normalized = String(email || '').toLowerCase().trim();
    if (!normalized) return null;

    return this.userRepository.findOne({
      where: { email: normalized },
      relations: ['roles', 'roles.permissions'],
    });
  }

  private async resolveRoles(
    roleIds?: number[],
    roleNames?: string[],
  ): Promise<Role[]> {
    const ids = Array.from(
      new Set(
        (roleIds || [])
          .map((id) => Number(id))
          .filter((n) => Number.isFinite(n) && n > 0),
      ),
    );
    const names = Array.from(
      new Set(
        (roleNames || [])
          .map((n) => String(n || '').trim().toUpperCase())
          .filter(Boolean),
      ),
    );

    if (!ids.length && !names.length) return [];

    const conditions: any[] = [];
    if (ids.length) conditions.push({ id: In(ids) });
    if (names.length) conditions.push({ name: In(names) });

    const roles = await this.roleRepository.find({ where: conditions });

    const foundIds = new Set(roles.map((r) => r.id));
    const foundNames = new Set(roles.map((r) => r.name.toUpperCase()));
    const missingIds = ids.filter((id) => !foundIds.has(id));
    const missingNames = names.filter((n) => !foundNames.has(n));

    if (missingIds.length || missingNames.length) {
      throw new BadRequestException(
        `Unknown role(s): ${[
          ...missingIds.map((id) => `id:${id}`),
          ...missingNames,
        ].join(', ')}`,
      );
    }

    return roles;
  }

  async create(dto: any): Promise<User> {
    const email = String(dto?.email || '').toLowerCase().trim();
    const password = dto?.password;
    const firstName = String(dto?.firstName || '').trim();
    const lastName = String(dto?.lastName || '').trim();

    if (!email || !password || !firstName || !lastName) {
      throw new BadRequestException(
        'email, password, firstName and lastName are required',
      );
    }
    if (String(password).length < 8) {
      throw new BadRequestException('Password must be at least 8 characters');
    }

    const existingUser = await this.findByEmail(email);
    if (existingUser) {
      throw new ConflictException('User with this email already exists');
    }

    const roles = await this.resolveRoles(dto?.roleIds, dto?.roleNames);
    const { roleIds, roleNames, ...rest } = dto || {};

    const user = this.userRepository.create({
      ...rest,
      email,
      password,
      firstName,
      lastName,
      isActive: dto?.isActive !== undefined ? !!dto.isActive : true,
      roles,
    });

    const saved = await this.userRepository.save(user);
    return this.findById(saved.id);
  }

  async update(id: number, dto: any): Promise<User> {
    const user = await this.findById(id);

    if (dto?.email !== undefined) {
      const email = String(dto.email || '').toLowerCase().trim();
      if (!email) throw new BadRequestException('Email cannot be empty');
      if (email !== user.email) {
        const existing = await this.findByEmail(email);
        if (existing && existing.id !== id) {
          throw new ConflictException('User with this email already exists');
        }
        user.email = email;
      }
    }

    if (dto?.password !== undefined && dto.password !== null && dto.password !== '') {
      if (String(dto.password).length < 8) {
        throw new BadRequestException('Password must be at least 8 characters');
      }
      user.password = dto.password;
    }

    if (dto?.firstName !== undefined) user.firstName = String(dto.firstName).trim();
    if (dto?.lastName !== undefined) user.lastName = String(dto.lastName).trim();
    if (dto?.phone !== undefined) user.phone = dto.phone;
    if (dto?.avatarUrl !== undefined) user.avatarUrl = dto.avatarUrl;
    if (dto?.isActive !== undefined) user.isActive = !!dto.isActive;

    if (dto?.roleIds !== undefined || dto?.roleNames !== undefined) {
      user.roles = await this.resolveRoles(dto.roleIds, dto.roleNames);
    }

    await this.userRepository.save(user);
    return this.findById(id);
  }

  async assignRoles(
    id: number,
    roleIds?: number[],
    roleNames?: string[],
  ): Promise<User> {
    const user = await this.findById(id);
    user.roles = await this.resolveRoles(roleIds, roleNames);
    await this.userRepository.save(user);
    return this.findById(id);
  }

  async setActive(id: number, isActive: boolean): Promise<User> {
    const user = await this.findById(id);
    user.isActive = !!isActive;
    await this.userRepository.save(user);
    return this.findById(id);
  }

  async delete(id: number): Promise<void> {
    const user = await this.findById(id);

    const isAdmin = user.roles?.some(
      (r) => r.name.toUpperCase() === 'ADMIN',
    );

    if (isAdmin) {
      const adminCount = await this.userRepository
        .createQueryBuilder('user')
        .leftJoin('user.roles', 'role')
        .where('UPPER(role.name) = :name', { name: 'ADMIN' })
        .getCount();

      if (adminCount <= 1) {
        throw new BadRequestException('Cannot delete the last admin user');
      }
    }

    await this.userRepository.remove(user);
  }

  async updateLastLogin(id: number): Promise<void> {
    await this.userRepository.update(id, {
      lastLoginAt: new Date(),
    });
  }

  async updatePassword(userId: number, password: string): Promise<void> {
    await this.findById(userId);

    let toStore = String(password || '');
    if (!/^\$2[aby]\$\d{2}\$/.test(toStore)) {
      toStore = await bcrypt.hash(toStore, 12);
    }

    await this.userRepository.update(userId, { password: toStore });
  }

  async validateUser(email: string, password: string): Promise<User | null> {
    const user = await this.findByEmail(email);
    if (!user) return null;

    const valid = await user.validatePassword(password);
    return valid ? user : null;
  }
}