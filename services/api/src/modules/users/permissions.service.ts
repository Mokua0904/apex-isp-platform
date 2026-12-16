import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { Permission } from './entities/permission.entity';
import { Role } from './entities/role.entity';

@Injectable()
export class PermissionsService {
  constructor(
    @InjectRepository(Permission)
    private readonly permissionRepository: Repository<Permission>,
    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,
  ) {}

  async findAll(): Promise<Permission[]> {
    return this.permissionRepository.find({ order: { name: 'ASC' } });
  }

  async findById(id: number): Promise<Permission> {
    const permission = await this.permissionRepository.findOne({ where: { id } });
    if (!permission) {
      throw new NotFoundException(`Permission with ID ${id} not found`);
    }
    return permission;
  }

  async findByName(name: string): Promise<Permission | null> {
    if (!name) return null;
    return this.permissionRepository.findOne({
      where: { name: String(name).trim().toLowerCase() },
    });
  }

  async findByNames(names: string[]): Promise<Permission[]> {
    const normalized = Array.from(
      new Set(
        (names || [])
          .map((n) => String(n || '').trim().toLowerCase())
          .filter(Boolean),
      ),
    );
    if (!normalized.length) return [];
    return this.permissionRepository.find({ where: { name: In(normalized) } });
  }

  async create(dto: any): Promise<Permission> {
    const name = String(dto?.name || '').trim().toLowerCase();
    if (!name) throw new BadRequestException('Permission name is required');

    const existing = await this.permissionRepository.findOne({ where: { name } });
    if (existing) throw new ConflictException('Permission already exists');

    const permission = this.permissionRepository.create({
      name,
      displayName: dto?.displayName || name,
      description: dto?.description,
    });

    const saved = await this.permissionRepository.save(permission);
    return this.findById(saved.id);
  }

  async update(id: number, dto: any): Promise<Permission> {
    const permission = await this.permissionRepository.findOne({ where: { id } });
    if (!permission) {
      throw new NotFoundException(`Permission with ID ${id} not found`);
    }

    if (dto?.name !== undefined) {
      const name = String(dto.name || '').trim().toLowerCase();
      if (!name) throw new BadRequestException('Permission name cannot be empty');
      if (name !== permission.name) {
        const existing = await this.permissionRepository.findOne({ where: { name } });
        if (existing) throw new ConflictException('Permission already exists');
        permission.name = name;
      }
    }

    if (dto?.displayName !== undefined) {
      permission.displayName = dto.displayName || permission.name;
    }
    if (dto?.description !== undefined) {
      permission.description = dto.description;
    }

    return this.permissionRepository.save(permission);
  }

  async delete(id: number): Promise<void> {
    const permission = await this.permissionRepository.findOne({ where: { id } });
    if (!permission) {
      throw new NotFoundException(`Permission with ID ${id} not found`);
    }

    const assignedCount = await this.roleRepository
      .createQueryBuilder('role')
      .innerJoin('role.permissions', 'permission')
      .where('permission.id = :id', { id })
      .getCount();

    if (assignedCount > 0) {
      throw new ConflictException('Permission is assigned to roles');
    }

    await this.permissionRepository.remove(permission);
  }
}