import { Injectable, Logger } from '@nestjs/common';
import { RouterOSAPI } from 'node-routeros';

@Injectable()
export class RadiusService {
  private readonly logger = new Logger(RadiusService.name);

  // Ideally, these come from your database (NAS settings)
  private getMikrotikConfig() {
    return {
      host: process.env.MIKROTIK_IP || '192.168.88.1',
      user: process.env.MIKROTIK_USER || 'admin',
      password: process.env.MIKROTIK_PASSWORD || '',
      port: 8728, // MikroTik API port
      timeout: 5,
    };
  }

  // Connects to the router
  private async connect(): Promise<RouterOSAPI> {
    const conn = new RouterOSAPI(this.getMikrotikConfig());
    await conn.connect();
    return conn;
  }

  // 1. Unblock User (Triggered by successful M-Pesa Payment)
  async activateUser(pppoeUsername: string) {
    let conn;
    try {
      conn = await this.connect();
      // Change profile to default and kick active session so they reconnect with internet
      await conn.write('/ppp/secret/set', [
        '=numbers=' + pppoeUsername,
        '=profile=default',
        '=disabled=no'
      ]);
      
      try {
        await conn.write('/ppp/active/remove', ['=numbers=' + pppoeUsername]);
      } catch (e) { /* Ignore if they are offline */ }
      
      this.logger.log(`[MikroTik] User ${pppoeUsername} ACTIVATED.`);
      return true;
    } catch (error) {
      this.logger.error(`[MikroTik] Failed to activate ${pppoeUsername}`, error.message);
      return false;
    } finally {
      if (conn) conn.close();
    }
  }

  // 2. Block User (Triggered by Expiry Cron Job)
  async suspendUser(pppoeUsername: string) {
    let conn;
    try {
      conn = await this.connect();
      // Change profile to 'suspended' (0 speed) and kick them offline
      await conn.write('/ppp/secret/set', [
        '=numbers=' + pppoeUsername,
        '=profile=suspended', 
        '=disabled=no'
      ]);
      
      try {
        await conn.write('/ppp/active/remove', ['=numbers=' + pppoeUsername]);
      } catch (e) { /* Ignore */ }

      this.logger.warn(`[MikroTik] User ${pppoeUsername} SUSPENDED.`);
      return true;
    } catch (error) {
      this.logger.error(`[MikroTik] Failed to suspend ${pppoeUsername}`, error.message);
      return false;
    } finally {
      if (conn) conn.close();
    }
  }

  // 3. Power Outage Resilience: Health Check & Sync
  async checkRouterHealth() {
    let conn;
    try {
      conn = await this.connect();
      // Just fetch active connections to prove it's alive
      const activeSessions = await conn.write('/ppp/active/print');
      this.logger.log(`[MikroTik] Router is ONLINE. Active sessions: ${activeSessions.length}`);
      return { status: 'online', sessions: activeSessions.length };
    } catch (error) {
      this.logger.error(`[MikroTik] Router is OFFLINE or unreachable (Power outage?).`, error.message);
      return { status: 'offline', sessions: 0 };
    } finally {
      if (conn) conn.close();
    }
  }
}