import { Injectable, NotFoundException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { RouterOSAPI } from 'node-routeros';
import { Nas } from './entities/nas.entity';

@Injectable()
export class NasService {
  private readonly logger = new Logger(NasService.name);

  constructor(
    @InjectRepository(Nas)
    private readonly nasRepo: Repository<Nas>,
  ) {}

  private sanitize(nas: Nas) {
    const { sharedSecret, apiPassword, ...safe } = nas;
    return safe;
  }

  private async connect(nas: Nas): Promise<RouterOSAPI> {
    const conn = new RouterOSAPI({
      host: nas.ipAddress,
      user: nas.apiUsername || process.env.MIKROTIK_USER || 'admin',
      password: nas.apiPassword || process.env.MIKROTIK_PASSWORD || '',
      port: nas.apiPort || 8728,
      timeout: 5,
    });
    await conn.connect();
    return conn;
  }

  async findAll() {
    const devices = await this.nasRepo.find({ order: { createdAt: 'DESC' } });
    return {
      devices: devices.map((d) => this.sanitize(d)),
      radiusServer: process.env.RADIUS_SERVER_IP || '127.0.0.1',
    };
  }

  async findOne(id: number) {
    const nas = await this.nasRepo.findOne({ where: { id } });
    if (!nas) throw new NotFoundException('NAS device not found');
    return {
      ...this.sanitize(nas),
      configuration: {
        radiusServer: process.env.RADIUS_SERVER_IP || '127.0.0.1',
        authPort: nas.authPort,
        accountingPort: nas.accountingPort,
        coaPort: nas.coaPort,
      },
    };
  }

  async create(nasData: Partial<Nas>) {
    const nas = this.nasRepo.create({
      ...nasData,
      status: 'OFFLINE',
      connectedUsers: 0,
    });
    const saved = await this.nasRepo.save(nas);
    return {
      success: true,
      message: 'NAS device added successfully',
      device: this.sanitize(saved),
    };
  }

  async update(id: number, updateData: Partial<Nas>) {
    const nas = await this.nasRepo.findOne({ where: { id } });
    if (!nas) throw new NotFoundException('NAS device not found');
    Object.assign(nas, updateData);
    const saved = await this.nasRepo.save(nas);
    return {
      success: true,
      message: 'NAS device updated successfully',
      device: this.sanitize(saved),
    };
  }

  async remove(id: number) {
    const nas = await this.nasRepo.findOne({ where: { id } });
    if (!nas) throw new NotFoundException('NAS device not found');
    await this.nasRepo.remove(nas);
    return { success: true, message: 'NAS device removed successfully' };
  }

  // Remote reboot via MikroTik API
  async restart(id: number) {
    const nas = await this.nasRepo.findOne({ where: { id } });
    if (!nas) throw new NotFoundException('NAS device not found');

    let conn: RouterOSAPI | undefined;
    try {
      conn = await this.connect(nas);
      await conn.write('/system/reboot');
      this.logger.warn(`Reboot command sent to NAS ${nas.name} (${nas.ipAddress})`);
      return {
        success: true,
        message: `Reboot command sent to ${nas.name}`,
      };
    } catch (error) {
      this.logger.error(`Failed to reboot NAS ${nas.id}: ${error.message}`);
      return {
        success: false,
        message: `Unable to reach NAS: ${error.message}`,
      };
    } finally {
      if (conn) conn.close();
    }
  }

  // Live status + DB update (handles power outages / lastSeen)
  async getStatus(id: number) {
    const nas = await this.nasRepo.findOne({ where: { id } });
    if (!nas) throw new NotFoundException('NAS device not found');

    let conn: RouterOSAPI | undefined;
    try {
      conn = await this.connect(nas);
      const resource = await conn.write('/system/resource/print');
      const active = await conn.write('/ppp/active/print');
      const res = resource[0] || {};

      const uptimeSeconds = Number(res.uptime || 0);
      const cpuUsage = Number(res['cpu-load'] || 0);
      const freeMem = Number(res['free-memory'] || 0);
      const totalMem = Number(res['total-memory'] || 1);
      const memoryUsage = Number((((totalMem - freeMem) / totalMem) * 100).toFixed(1));

      nas.status = 'ONLINE';
      nas.uptimeSeconds = uptimeSeconds;
      nas.cpuUsage = cpuUsage;
      nas.memoryUsage = memoryUsage;
      nas.connectedUsers = active.length;
      nas.lastSeen = new Date();
      nas.logSourceHealthy = true; // API reachable = log source healthy
      await this.nasRepo.save(nas);

      return {
        deviceId: nas.id,
        status: nas.status,
        uptimeSeconds,
        cpuUsage: `${cpuUsage}%`,
        memoryUsage: `${memoryUsage}%`,
        activeSessions: active.length,
        throughput: {
          download: `${nas.downloadMbps} Mbps`,
          upload: `${nas.uploadMbps} Mbps`,
        },
        lastSeen: nas.lastSeen,
        logSourceHealthy: nas.logSourceHealthy,
      };
    } catch (error) {
      nas.status = 'OFFLINE';
      nas.connectedUsers = 0;
      nas.logSourceHealthy = false;
      await this.nasRepo.save(nas);
      this.logger.error(`NAS ${nas.id} offline/unreachable: ${error.message}`);

      return {
        deviceId: nas.id,
        status: 'OFFLINE',
        message: 'Device unreachable (power outage or link down)',
        lastSeen: nas.lastSeen,
        logSourceHealthy: false,
      };
    } finally {
      if (conn) conn.close();
    }
  }

  // Live active PPPoE sessions from router
  async getActiveSessions(id: number) {
    const nas = await this.nasRepo.findOne({ where: { id } });
    if (!nas) throw new NotFoundException('NAS device not found');

    let conn: RouterOSAPI | undefined;
    try {
      conn = await this.connect(nas);
      const active = await conn.write('/ppp/active/print');

      return {
        deviceId: nas.id,
        sessions: active.map((s: any) => ({
          username: s.name,
          ipAddress: s.address,
          sessionTime: s.uptime || '0s',
          callSub: s['caller-id'] || 'unknown',
        })),
      };
    } catch (error) {
      return {
        deviceId: nas.id,
        sessions: [],
        error: `Unable to fetch sessions: ${error.message}`,
      };
    } finally {
      if (conn) conn.close();
    }
  }

  // Poll all NAS devices (used by worker/system cron for power outage recovery)
  async healthCheckAll() {
    const devices = await this.nasRepo.find();
    const results = [];
    for (const d of devices) {
      const status = await this.getStatus(d.id);
      results.push({ id: d.id, name: d.name, status: status.status });
    }
    return { checked: results.length, results };
  }
}