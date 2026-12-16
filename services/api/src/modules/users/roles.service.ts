import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { Role } from './entities/role.entity';
import { Permission } from './entities/permission.entity';

@Injectable()
export class RolesService {
  constructor(
    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,
    @InjectRepository(Permission)
    private readonly permissionRepository: Repository<Permission>,
  ) {}

  async findAll(): Promise<Role[]> {
    return this.roleRepository.find({
      relations: ['permissions'],
      order: { name: 'ASC' },
    });
  }

  async findById(id: number): Promise<Role> {
    const role = await this.roleRepository.findOne({
      where: { id },
      relations: ['permissions'],
    });
    if (!role) throw new NotFoundException(`Role with ID ${id} not found`);
    return role;
  }

  async findByName(name: string): Promise<Role | null> {
    if (!name) return null;
    return this.roleRepository.findOne({
      where: { name: String(name).trim().toUpperCase() },
      relations: ['permissions'],
    });
  }

  private async resolvePermissions(
    permissionIds?: number[],
    permissionNames?: string[],
  ): Promise<Permission[]> {
    const ids = Array.from(
      new Set(
        (permissionIds || [])
          .map((id) => Number(id))
          .filter((n) => Number.isFinite(n) && n > 0),
      ),
    );
    const names = Array.from(
      new Set(
        (permissionNames || [])
          .map((n) => String(n || '').trim().toLowerCase())
          .filter(Boolean),
      ),
    );

    if (!ids.length && !names.length) return [];

    const conditions: any[] = [];
    if (ids.length) conditions.push({ id: In(ids) });
    if (names.length) conditions.push({ name: In(names) });

    const permissions = await this.permissionRepository.find({ where: conditions });

    const foundIds = new Set(permissions.map((p) => p.id));
    const foundNames = new Set(permissions.map((p) => p.name.toLowerCase()));
    const missingIds = ids.filter((id) => !foundIds.has(id));
    const missingNames = names.filter((n) => !foundNames.has(n));

    if (missingIds.length || missingNames.length) {
      throw new BadRequestException(
        `Unknown permission(s): ${[
          ...missingIds.map((id) => `id:${id}`),
          ...missingNames,
        ].join(', ')}`,
      );
    }

    return permissions;
  }

  async create(dto: any): Promise<Role> {
    const name = String(dto?.name || '').trim().toUpperCase();
    if (!name) throw new BadRequestException('Role name is required');

    const existing = await this.roleRepository.findOne({ where: { name } });
    if (existing) throw new ConflictException('Role already exists');

    const permissions = await this.resolvePermissions(
      dto?.permissionIds,
      dto?.permissionNames,
    );

    const role = this.roleRepository.create({
      name,
      displayName: dto?.displayName || name,
      description: dto?.description,
      isSystem: !!dto?.isSystem,
      permissions,
    });

    const saved = await this.roleRepository.save(role);
    return this.findById(saved.id);
  }

  async update(id: number, dto: any): Promise<Role> {
    const role = await this.roleRepository.findOne({
      where: { id },
      relations: ['permissions'],
    });
    if (!role) throw new NotFoundException(`Role with ID ${id} not found`);

    if (dto?.name !== undefined) {
      const name = String(dto.name || '').trim().toUpperCase();
      if (!name) throw new BadRequestException('Role name cannot be empty');
      if (name !== role.name) {
        const existing = await this.roleRepository.findOne({ where: { name } });
        if (existing) throw new ConflictException('Role already exists');
        role.name = name;
      }
    }

    if (dto?.displayName !== undefined) {
      role.displayName = dto.displayName || role.name;
    }
    if (dto?.description !== undefined) {
      role.description = dto.description;
    }
    if (dto?.isSystem !== undefined) {
      role.isSystem = !!dto.isSystem;
    }
    if (dto?.permissionIds !== undefined || dto?.permissionNames !== undefined) {
      role.permissions = await this.resolvePermissions(
        dto.permissionIds,
        dto.permissionNames,
      );
    }

    await this.roleRepository.save(role);
    return this.findById(id);
  }

  async assignPermissions(
    id: number,
    permissionIds?: number[],
    permissionNames?: string[],
  ): Promise<Role> {
    const role = await this.roleRepository.findOne({
      where: { id },
      relations: ['permissions'],
    });
    if (!role) throw new NotFoundException(`Role with ID ${id} not found`);

    role.permissions = await this.resolvePermissions(
      permissionIds,
      permissionNames,
    );
    await this.roleRepository.save(role);
    return this.findById(id);
  }

  async delete(id: number): Promise<void> {
    const role = await this.roleRepository.findOne({
      where: { id },
      relations: ['users'],
    });
    if (!role) throw new NotFoundException(`Role with ID ${id} not found`);
    if (role.isSystem) {
      throw new ConflictException('System roles cannot be deleted');
    }
    if (role.users && role.users.length > 0) {
      throw new ConflictException('Role is assigned to users');
    }
    await this.roleRepository.remove(role);
  }
}