import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Location } from './entities/location.entity';
import { ZoneHistory } from './entities/zone-history.entity';
import { SystemSetting } from './entities/system-setting.entity';

@Injectable()
export class SystemService {
  constructor(
    @InjectRepository(Location)
    private readonly locationRepo: Repository<Location>,
    @InjectRepository(ZoneHistory)
    private readonly historyRepo: Repository<ZoneHistory>,
    @InjectRepository(SystemSetting)
    private readonly settingRepo: Repository<SystemSetting>,
  ) {}

  // --- ZONES (Requirement #04) ---
  async getZones(includeInactive = false) {
    const where = includeInactive ? {} : { isActive: true };
    const zones = await this.locationRepo.find({
      where,
      order: { name: 'ASC' },
    });
    return { zones, total: zones.length };
  }

  async getZone(id: number) {
    const zone = await this.locationRepo.findOne({ where: { id } });
    if (!zone) throw new NotFoundException('Zone not found');
    const history = await this.historyRepo.find({
      where: { zoneId: id },
      order: { createdAt: 'DESC' },
    });
    return { ...zone, history };
  }

  async createZone(dto: Partial<Location>, actorId?: number) {
    if (!dto.name) throw new BadRequestException('Zone name is required');

    const code = dto.code || `ZN-${dto.name.toUpperCase().replace(/\s+/g, '-')}`;
    const zone = this.locationRepo.create({
      ...dto,
      code,
      country: dto.country || 'Kenya',
      isActive: true,
    });
    const saved = await this.locationRepo.save(zone);

    await this.historyRepo.save(
      this.historyRepo.create({
        zoneId: saved.id,
        newName: saved.name,
        action: 'CREATED',
        actorId,
      }),
    );

    return saved;
  }

  async renameZone(id: number, newName: string, actorId?: number, reason?: string) {
    const zone = await this.locationRepo.findOne({ where: { id } });
    if (!zone) throw new NotFoundException('Zone not found');
    if (!newName) throw new BadRequestException('New zone name is required');

    const previousName = zone.name;
    zone.name = newName;
    const saved = await this.locationRepo.save(zone);

    await this.historyRepo.save(
      this.historyRepo.create({
        zoneId: id,
        previousName,
        newName,
        action: 'RENAMED',
        actorId,
        reason,
      }),
    );

    return saved;
  }

  async deactivateZone(id: number, actorId?: number, reason?: string) {
    const zone = await this.locationRepo.findOne({ where: { id } });
    if (!zone) throw new NotFoundException('Zone not found');
    if (!zone.isActive) throw new BadRequestException('Zone is already inactive');

    zone.isActive = false;
    zone.deactivatedAt = new Date();
    const saved = await this.locationRepo.save(zone);

    await this.historyRepo.save(
      this.historyRepo.create({
        zoneId: id,
        previousName: zone.name,
        action: 'DEACTIVATED',
        actorId,
        reason,
      }),
    );

    return saved;
  }

  // --- BUSINESS & SYSTEM SETTINGS (Requirement #16) ---
  async getSettings() {
    let settings = await this.settingRepo.findOne({ where: {} });
    if (!settings) {
      settings = await this.settingRepo.save(this.settingRepo.create({}));
    }
    return settings;
  }

  async updateSettings(dto: Partial<SystemSetting>) {
    const settings = await this.getSettings();
    Object.assign(settings, dto);
    return this.settingRepo.save(settings);
  }
}