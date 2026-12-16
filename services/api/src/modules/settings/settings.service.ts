import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import { InjectRepository, InjectDataSource } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { URLSearchParams } from 'url';
import { createHash, randomBytes, createCipheriv, createDecipheriv } from 'crypto';
import * as net from 'net';
import * as os from 'os';
import { Setting } from './entities/setting.entity';
import { NotificationOutcome } from './entities/notification-outcome.entity';
import { SystemSetting } from '../system/entities/system-setting.entity';
import { NasService } from '../nas/nas.service';

const SMS_DEFAULTS = {
  provider: 'TWILIO',
  twilio: { enabled: false, accountSid: '', authToken: '', fromNumber: '' },
  httpSms: {
    enabled: false,
    gatewayUrl: '',
    apiKey: '',
    username: '',
    password: '',
    senderId: 'APEXISP',
  },
  africasTalking: { enabled: false, username: '', apiKey: '', senderId: 'APEXISP' },
  templates: {
    welcome: 'Welcome to Apex ISP! Your account is now active.',
    payment: 'Thank you for your payment. Your Apex ISP service continues.',
    expiryReminder:
      'Dear customer, your Apex ISP subscription expires soon. Renew to avoid interruption.',
    suspension: 'Your Apex ISP service has been suspended due to non-payment.',
    reactivation: 'Your Apex ISP service has been reactivated. Welcome back!',
    complaintUpdate: 'Your Apex ISP support ticket has been updated.',
  },
};

const EMAIL_DEFAULTS = {
  enabled: false,
  smtp: {
    host: '',
    port: 587,
    secure: false,
    username: '',
    password: '',
    fromName: 'Apex ISP',
    fromEmail: '',
  },
  templates: {
    welcome: 'Welcome to Apex ISP',
    invoice: 'Your Apex ISP invoice is ready',
    payment: 'Payment confirmation',
    suspension: 'Service suspension notice',
  },
};

const RADIUS_DEFAULTS = {
  authPort: 1812,
  accountingPort: 1813,
  coaPort: 3799,
  sharedSecret: '',
};

const SYSTEM_DEFAULTS = {
  debugMode: false,
  logLevel: 'info',
  maintenanceMode: false,
  backup: {
    enabled: true,
    frequency: 'daily',
    retentionDays: 30,
    lastBackup: null,
  },
};

export interface SendSmsResult {
  success: boolean;
  provider: string;
  providerMessageId?: string;
  error?: string;
}

@Injectable()
export class SettingsService {
  private readonly logger = new Logger(SettingsService.name);

  constructor(
    @InjectRepository(Setting)
    private readonly settingRepo: Repository<Setting>,
    @InjectRepository(NotificationOutcome)
    private readonly outcomeRepo: Repository<NotificationOutcome>,
    @InjectRepository(SystemSetting)
    private readonly systemRepo: Repository<SystemSetting>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly httpService: HttpService,
    private readonly nasService: NasService,
  ) {}

  // ==================== ENCRYPTION & MERGE HELPERS ====================

  private getEncryptionKey(): Buffer {
    const secret =
      process.env.SETTINGS_ENCRYPTION_KEY ||
      'apex-isp-local-settings-key-change-in-production';
    return createHash('sha256').update(secret).digest();
  }

  private encryptSecret(plain: string): string {
    if (!plain) return '';
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.getEncryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  private decryptSecret(value: string): string {
    if (!value) return '';
    if (!value.startsWith('enc:v1:')) return value; // legacy/plain compatibility
    const parts = value.split(':');
    if (parts.length !== 5) return '';
    const [, , ivHex, tagHex, dataHex] = parts;
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.getEncryptionKey(),
        Buffer.from(ivHex, 'hex'),
      );
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
      return Buffer.concat([
        decipher.update(Buffer.from(dataHex, 'hex')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      return '';
    }
  }

  private resolveSecret(incoming: any, existing: string): string {
    if (incoming === undefined || incoming === null) return existing || '';
    const s = String(incoming);
    if (!s || s === '••••••••' || s === '********') return existing || '';
    return this.encryptSecret(s);
  }

  private mask(value?: string): string {
    return value ? '••••••••' : '';
  }

  private isPlainObject(v: any): boolean {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  private deepMerge(base: any, override: any): any {
    if (Array.isArray(base) || Array.isArray(override)) {
      return override !== undefined ? override : base;
    }
    if (this.isPlainObject(base) && this.isPlainObject(override)) {
      const out: any = { ...base };
      for (const key of Object.keys(override)) {
        out[key] = this.deepMerge(base[key], override[key]);
      }
      return out;
    }
    return override !== undefined ? override : base;
  }

  private async getRawSetting(
    key: string,
    defaults: any,
  ): Promise<{ row: Setting; value: any }> {
    let row = await this.settingRepo.findOne({ where: { key } });
    if (!row) {
      row = await this.settingRepo.save(
        this.settingRepo.create({ key, category: key, value: defaults }),
      );
    }
    const value = this.deepMerge(defaults, row.value || {});
    return { row, value };
  }

  private async saveSetting(
    row: Setting,
    value: any,
    category: string,
    actorId?: number,
  ): Promise<Setting> {
    row.value = value;
    row.category = category;
    if (actorId) row.updatedBy = actorId;
    return this.settingRepo.save(row);
  }

  private providerStatus(configured: boolean, enabled: boolean): string {
    if (!configured) return 'Not Configured';
    return enabled ? 'Active' : 'Disabled';
  }

  private normalizeKenyanPhone(phone: string): string {
    if (!phone) throw new BadRequestException('Phone number is required');
    const digits = String(phone).replace(/\D/g, '');
    if (digits.startsWith('254') && digits.length === 12) return `+${digits}`;
    if (digits.startsWith('0') && digits.length === 10) return `+254${digits.slice(1)}`;
    if (digits.length === 9 && (digits.startsWith('7') || digits.startsWith('1'))) {
      return `+254${digits}`;
    }
    throw new BadRequestException(
      'Invalid Kenyan phone number. Use +2547XXXXXXXX, 2547XXXXXXXX or 07XXXXXXXX',
    );
  }

  private checkTcp(host: string, port: number, timeoutMs = 1500): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = new net.Socket();
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(ok);
      };
      socket.setTimeout(timeoutMs);
      socket.once('connect', () => done(true));
      socket.once('timeout', () => done(false));
      socket.once('error', () => done(false));
      socket.connect(port, host);
    });
  }

  private extractError(err: any): string {
    return (
      err?.response?.data?.message ||
      err?.response?.data?.error ||
      err?.response?.data?.SMSMessageData?.message ||
      err?.message ||
      'Unknown error'
    );
  }

  // ==================== SMS CONFIG ====================

  private async getSmsConfigInternal(): Promise<any> {
    const { value } = await this.getRawSetting('sms', SMS_DEFAULTS);
    const cfg = this.deepMerge(SMS_DEFAULTS, value);
    cfg.twilio.authToken = this.decryptSecret(cfg.twilio.authToken);
    cfg.httpSms.apiKey = this.decryptSecret(cfg.httpSms.apiKey);
    cfg.httpSms.password = this.decryptSecret(cfg.httpSms.password);
    cfg.africasTalking.apiKey = this.decryptSecret(cfg.africasTalking.apiKey);
    return cfg;
  }

  async getSMSSettings() {
    const { value: cfg } = await this.getRawSetting('sms', SMS_DEFAULTS);

    const twilioConfigured = !!(
      cfg.twilio.accountSid &&
      cfg.twilio.authToken &&
      cfg.twilio.fromNumber
    );
    const httpConfigured = !!(cfg.httpSms.gatewayUrl && cfg.httpSms.apiKey);
    const atConfigured = !!(cfg.africasTalking.username && cfg.africasTalking.apiKey);

    return {
      provider: cfg.provider || 'TWILIO',
      twilio: {
        enabled: !!cfg.twilio.enabled,
        accountSid: cfg.twilio.accountSid || '',
        authToken: this.mask(cfg.twilio.authToken),
        fromNumber: cfg.twilio.fromNumber || '',
        configured: twilioConfigured,
        status: this.providerStatus(twilioConfigured, cfg.twilio.enabled),
      },
      httpSms: {
        enabled: !!cfg.httpSms.enabled,
        gatewayUrl: cfg.httpSms.gatewayUrl || '',
        apiKey: this.mask(cfg.httpSms.apiKey),
        username: cfg.httpSms.username || '',
        password: this.mask(cfg.httpSms.password),
        senderId: cfg.httpSms.senderId || 'APEXISP',
        configured: httpConfigured,
        status: this.providerStatus(httpConfigured, cfg.httpSms.enabled),
      },
      africasTalking: {
        enabled: !!cfg.africasTalking.enabled,
        username: cfg.africasTalking.username || '',
        apiKey: this.mask(cfg.africasTalking.apiKey),
        senderId: cfg.africasTalking.senderId || 'APEXISP',
        configured: atConfigured,
        status: this.providerStatus(atConfigured, cfg.africasTalking.enabled),
      },
      templates: cfg.templates,
    };
  }

  async updateTwilioSettings(config: any) {
    const { row, value: cfg } = await this.getRawSetting('sms', SMS_DEFAULTS);
    const t = config || {};
    if (t.accountSid !== undefined) cfg.twilio.accountSid = t.accountSid;
    if (t.fromNumber !== undefined) cfg.twilio.fromNumber = t.fromNumber;
    cfg.twilio.authToken = this.resolveSecret(t.authToken, cfg.twilio.authToken);
    if (t.enabled !== undefined) cfg.twilio.enabled = !!t.enabled;
    if (cfg.twilio.enabled) cfg.provider = 'TWILIO';

    if (
      cfg.twilio.enabled &&
      (!cfg.twilio.accountSid || !cfg.twilio.authToken || !cfg.twilio.fromNumber)
    ) {
      throw new BadRequestException(
        'Twilio Account SID, Auth Token and From Number are required when enabled',
      );
    }

    await this.saveSetting(row, cfg, 'sms', t.actorId);
    return {
      success: true,
      message: 'Twilio SMS settings updated successfully',
      settings: (await this.getSMSSettings()).twilio,
    };
  }

  async updateHttpSmsSettings(config: any) {
    const { row, value: cfg } = await this.getRawSetting('sms', SMS_DEFAULTS);
    const h = config || {};
    if (h.gatewayUrl !== undefined) cfg.httpSms.gatewayUrl = h.gatewayUrl;
    if (h.username !== undefined) cfg.httpSms.username = h.username;
    if (h.senderId !== undefined) cfg.httpSms.senderId = h.senderId;
    cfg.httpSms.apiKey = this.resolveSecret(h.apiKey, cfg.httpSms.apiKey);
    cfg.httpSms.password = this.resolveSecret(h.password, cfg.httpSms.password);
    if (h.enabled !== undefined) cfg.httpSms.enabled = !!h.enabled;
    if (cfg.httpSms.enabled) cfg.provider = 'HTTP';

    if (cfg.httpSms.enabled && (!cfg.httpSms.gatewayUrl || !cfg.httpSms.apiKey)) {
      throw new BadRequestException(
        'HTTP SMS Gateway URL and API Key are required when enabled',
      );
    }

    await this.saveSetting(row, cfg, 'sms', h.actorId);
    return {
      success: true,
      message: 'HTTP SMS gateway settings updated successfully',
      settings: (await this.getSMSSettings()).httpSms,
    };
  }

  async updateAfricasTalkingSettings(config: any) {
    const { row, value: cfg } = await this.getRawSetting('sms', SMS_DEFAULTS);
    const a = config || {};
    if (a.username !== undefined) cfg.africasTalking.username = a.username;
    if (a.senderId !== undefined) cfg.africasTalking.senderId = a.senderId;
    cfg.africasTalking.apiKey = this.resolveSecret(a.apiKey, cfg.africasTalking.apiKey);
    if (a.enabled !== undefined) cfg.africasTalking.enabled = !!a.enabled;
    if (cfg.africasTalking.enabled) cfg.provider = 'AFRICASTALKING';

    if (
      cfg.africasTalking.enabled &&
      (!cfg.africasTalking.username || !cfg.africasTalking.apiKey)
    ) {
      throw new BadRequestException(
        "Africa's Talking username and API key are required when enabled",
      );
    }

    await this.saveSetting(row, cfg, 'sms', a.actorId);
    return {
      success: true,
      message: "Africa's Talking SMS settings updated successfully",
      settings: (await this.getSMSSettings()).africasTalking,
    };
  }

  async updateSmsTemplates(config: any) {
    const { row, value: cfg } = await this.getRawSetting('sms', SMS_DEFAULTS);
    const allowed = [
      'welcome',
      'payment',
      'expiryReminder',
      'suspension',
      'reactivation',
      'complaintUpdate',
    ];
    const templates = config?.templates || config || {};
    for (const key of allowed) {
      if (templates[key] !== undefined) cfg.templates[key] = String(templates[key]);
    }
    await this.saveSetting(row, cfg, 'sms', config?.actorId);
    return { success: true, message: 'SMS templates updated', templates: cfg.templates };
  }

  // ==================== SMS PROVIDER DISPATCH ====================

  private async dispatchSms(
    provider: string,
    to: string,
    message: string,
    cfg: any,
  ): Promise<SendSmsResult> {
    try {
      let providerMessageId = 'SENT';

      if (provider === 'TWILIO') {
        if (!cfg.twilio.accountSid || !cfg.twilio.authToken || !cfg.twilio.fromNumber) {
          throw new Error('Twilio is not configured');
        }
        const url = `https://api.twilio.com/2010-04-01/Accounts/${cfg.twilio.accountSid}/Messages.json`;
        const body = new URLSearchParams({
          To: to,
          From: cfg.twilio.fromNumber,
          Body: message,
        }).toString();
        const res = await firstValueFrom(
          this.httpService.post(url, body, {
            auth: { username: cfg.twilio.accountSid, password: cfg.twilio.authToken },
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          }),
        );
        providerMessageId = res.data?.sid || 'TWILIO_SENT';
      } else if (provider === 'AFRICASTALKING') {
        if (!cfg.africasTalking.username || !cfg.africasTalking.apiKey) {
          throw new Error("Africa's Talking is not configured");
        }
        const params: any = {
          username: cfg.africasTalking.username,
          to,
          message,
        };
        if (cfg.africasTalking.senderId) params.from = cfg.africasTalking.senderId;
        const body = new URLSearchParams(params).toString();
        const res = await firstValueFrom(
          this.httpService.post(
            'https://api.africastalking.com/version1/messaging',
            body,
            {
              headers: {
                apiKey: cfg.africasTalking.apiKey,
                Accept: 'application/json',
                'Content-Type': 'application/x-www-form-urlencoded',
              },
            },
          ),
        );
        const rec = res.data?.SMSMessageData?.Recipients?.[0];
        if (rec?.statusCode && Number(rec.statusCode) >= 400) {
          throw new Error(rec.status || "Africa's Talking rejected the message");
        }
        providerMessageId = rec?.messageId || 'AT_SENT';
      } else if (provider === 'HTTP') {
        if (!cfg.httpSms.gatewayUrl) {
          throw new Error('HTTP SMS gateway URL is not configured');
        }
        const headers: any = { 'Content-Type': 'application/json' };
        if (cfg.httpSms.apiKey) headers.Authorization = `Bearer ${cfg.httpSms.apiKey}`;
        if (cfg.httpSms.username && cfg.httpSms.password) {
          headers.Authorization = `Basic ${Buffer.from(
            `${cfg.httpSms.username}:${cfg.httpSms.password}`,
          ).toString('base64')}`;
        }
        const res = await firstValueFrom(
          this.httpService.post(
            cfg.httpSms.gatewayUrl,
            {
              to,
              message,
              senderId: cfg.httpSms.senderId,
              username: cfg.httpSms.username || undefined,
            },
            { headers },
          ),
        );
        providerMessageId = res.data?.messageId || res.data?.id || 'HTTP_SENT';
      } else {
        throw new Error(`Unsupported SMS provider: ${provider}`);
      }

      return { success: true, provider, providerMessageId };
    } catch (err: any) {
      this.logger.error(`SMS dispatch failed via ${provider}: ${this.extractError(err)}`);
      return { success: false, provider, error: this.extractError(err) };
    }
  }

  private resolveProvider(cfg: any, override?: string): string {
    let provider = String(override || cfg.provider || 'TWILIO').toUpperCase();
    if (['AT', 'AFRICA_S_TALKING', 'AFRICAS_TALKING'].includes(provider)) {
      provider = 'AFRICASTALKING';
    }
    if (['HTTP_SMS', 'HTTPSMS'].includes(provider)) {
      provider = 'HTTP';
    }
    if (!['TWILIO', 'AFRICASTALKING', 'HTTP'].includes(provider)) {
      throw new BadRequestException('Unsupported SMS gateway');
    }
    return provider;
  }

  // PUBLIC: Used by NotificationsService for actual delivery
  async sendSms(to: string, message: string): Promise<SendSmsResult> {
    const phone = this.normalizeKenyanPhone(to);
    const cfg = await this.getSmsConfigInternal();
    const provider = this.resolveProvider(cfg);
    return this.dispatchSms(provider, phone, message, cfg);
  }

  // PUBLIC: Admin test SMS with delivery-outcome recording + dedupe
  private async sendSmsWithOutcome(
    provider: string,
    to: string,
    message: string,
    cfg: any,
    messageHash: string,
  ): Promise<{
    success: boolean;
    providerMessageId?: string;
    error?: string;
    outcomeId?: number;
    duplicate?: boolean;
  }> {
    const existing = await this.outcomeRepo.findOne({ where: { messageHash } });
    if (existing && existing.status === 'SENT') {
      return {
        success: true,
        providerMessageId: existing.providerMessageId,
        outcomeId: existing.id,
        duplicate: true,
      };
    }

    const outcome = this.outcomeRepo.create({
      channel: 'SMS',
      provider,
      recipient: to,
      messageHash,
      status: 'PENDING',
      attempts: 1,
    });

    let saved: NotificationOutcome;
    try {
      saved = await this.outcomeRepo.save(outcome);
    } catch {
      const dup = await this.outcomeRepo.findOne({ where: { messageHash } });
      return {
        success: dup?.status === 'SENT',
        providerMessageId: dup?.providerMessageId,
        outcomeId: dup?.id,
        duplicate: true,
      };
    }

    const result = await this.dispatchSms(provider, to, message, cfg);

    if (result.success) {
      saved.status = 'SENT';
      saved.providerMessageId = result.providerMessageId;
      saved.error = undefined;
    } else {
      saved.status = 'FAILED';
      saved.error = result.error;
    }

    await this.outcomeRepo.save(saved);
    return {
      success: result.success,
      providerMessageId: result.providerMessageId,
      error: result.error,
      outcomeId: saved.id,
    };
  }

  async testSmsConfiguration(testData: any) {
    const phone = this.normalizeKenyanPhone(testData.phoneNumber);
    const message = String(testData.message || 'Test message from Apex ISP');
    const cfg = await this.getSmsConfigInternal();
    const provider = this.resolveProvider(cfg, testData.gateway);

    const dedupeInput =
      testData.dedupeKey || `${provider}|${phone}|${message}|${Date.now()}`;
    const messageHash = createHash('sha256').update(dedupeInput).digest('hex');

    const result = await this.sendSmsWithOutcome(provider, phone, message, cfg, messageHash);

    return {
      success: result.success,
      message: result.success
        ? result.duplicate
          ? 'Duplicate notice blocked (already sent)'
          : 'Test SMS sent successfully'
        : `Test SMS failed: ${result.error || 'Unknown error'}`,
      details: {
        phoneNumber: phone,
        message,
        gateway: provider,
        sentAt: new Date().toISOString(),
        providerMessageId: result.providerMessageId,
        outcomeId: result.outcomeId,
        duplicate: !!result.duplicate,
      },
    };
  }

  // ==================== EMAIL CONFIG ====================

  async getEmailSettings() {
    const { value: cfg } = await this.getRawSetting('email', EMAIL_DEFAULTS);
    const configured = !!(cfg.smtp.host && cfg.smtp.username && cfg.smtp.password);
    return {
      enabled: !!cfg.enabled,
      configured,
      smtp: {
        host: cfg.smtp.host || '',
        port: Number(cfg.smtp.port || 587),
        secure: !!cfg.smtp.secure,
        username: cfg.smtp.username || '',
        password: this.mask(cfg.smtp.password),
        fromName: cfg.smtp.fromName || 'Apex ISP',
        fromEmail: cfg.smtp.fromEmail || '',
      },
      templates: cfg.templates,
    };
  }

  async updateEmailSettings(config: any) {
    const { row, value: cfg } = await this.getRawSetting('email', EMAIL_DEFAULTS);
    const smtp = config?.smtp || {};
    if (smtp.host !== undefined) cfg.smtp.host = smtp.host;
    if (smtp.port !== undefined) cfg.smtp.port = Number(smtp.port);
    if (smtp.secure !== undefined) cfg.smtp.secure = !!smtp.secure;
    if (smtp.username !== undefined) cfg.smtp.username = smtp.username;
    if (smtp.fromName !== undefined) cfg.smtp.fromName = smtp.fromName;
    if (smtp.fromEmail !== undefined) cfg.smtp.fromEmail = smtp.fromEmail;
    cfg.smtp.password = this.resolveSecret(smtp.password, cfg.smtp.password);
    if (config?.enabled !== undefined) cfg.enabled = !!config.enabled;
    if (config?.templates) {
      cfg.templates = this.deepMerge(cfg.templates, config.templates);
    }

    if (cfg.enabled && (!cfg.smtp.host || !cfg.smtp.username || !cfg.smtp.password)) {
      throw new BadRequestException(
        'SMTP host, username and password are required when email is enabled',
      );
    }

    await this.saveSetting(row, cfg, 'email', config?.actorId);
    return {
      success: true,
      message: 'Email settings updated successfully',
      settings: await this.getEmailSettings(),
    };
  }

  // ==================== COMPANY SETTINGS ====================

  private async getSystemRow(): Promise<SystemSetting> {
    let s = await this.systemRepo.findOne({ where: {} });
    if (!s) s = await this.systemRepo.save(this.systemRepo.create({}));
    return s;
  }

  async getCompanySettings() {
    const s = await this.getSystemRow();
    return {
      company: {
        name: s.companyName,
        email: s.companyEmail || '',
        phone: s.supportPhone || '',
        address: s.companyAddress || '',
        website: s.companyWebsite || '',
        logo: s.logoUrl || '',
        timezone: s.timezone,
        currency: s.currency,
        taxRate: s.vatRate,
        taxEnabled: !!s.taxEnabled,
        kraPin: s.kraPin || '',
        mpesaPaybill: s.mpesaPaybill || '',
        smsSenderId: s.smsSenderId,
        language: s.language,
      },
      billing: {
        invoicePrefix: s.invoicePrefix,
        dueDate: s.invoiceDueDays,
        lateFee: s.lateFeePercent,
        gracePeriod: s.gracePeriodDays,
        autoSuspend: !!s.autoSuspend,
        natLogRetentionDays: s.natLogRetentionDays,
      },
    };
  }

  async updateCompanySettings(config: any) {
    const s = await this.getSystemRow();
    const c = config?.company || config || {};
    const b = config?.billing || {};

    if (c.name !== undefined) s.companyName = String(c.name);
    if (c.email !== undefined) s.companyEmail = c.email;
    if (c.phone !== undefined) s.supportPhone = c.phone;
    if (c.address !== undefined) s.companyAddress = c.address;
    if (c.website !== undefined) s.companyWebsite = c.website;
    if (c.logo !== undefined) s.logoUrl = c.logo;
    if (c.timezone !== undefined) s.timezone = c.timezone;
    if (c.currency !== undefined) s.currency = c.currency;
    if (c.taxRate !== undefined) s.vatRate = Number(c.taxRate);
    if (c.taxEnabled !== undefined) s.taxEnabled = !!c.taxEnabled;
    if (c.kraPin !== undefined) s.kraPin = c.kraPin;
    if (c.mpesaPaybill !== undefined) s.mpesaPaybill = c.mpesaPaybill;
    if (c.smsSenderId !== undefined) s.smsSenderId = c.smsSenderId;
    if (c.language !== undefined) s.language = c.language;

    if (b.invoicePrefix !== undefined) s.invoicePrefix = String(b.invoicePrefix);
    if (b.dueDate !== undefined) s.invoiceDueDays = Number(b.dueDate);
    if (b.lateFee !== undefined) s.lateFeePercent = Number(b.lateFee);
    if (b.gracePeriod !== undefined) s.gracePeriodDays = Number(b.gracePeriod);
    if (b.autoSuspend !== undefined) s.autoSuspend = !!b.autoSuspend;
    if (b.natLogRetentionDays !== undefined) {
      s.natLogRetentionDays = Number(b.natLogRetentionDays);
    }

    await this.systemRepo.save(s);
    return {
      success: true,
      message: 'Company settings updated successfully',
      settings: await this.getCompanySettings(),
    };
  }

  // ==================== RADIUS SETTINGS ====================

  async getRadiusSettings() {
    const { value: cfg } = await this.getRawSetting('radius', RADIUS_DEFAULTS);
    const { value: control } = await this.getRawSetting('radius_control', {
      requestedAt: null,
      status: 'IDLE',
    });

    const host = process.env.FREERADIUS_HOST || 'freeradius';
    const authPort = Number(cfg.authPort || process.env.RADIUS_AUTH_PORT || 1812);
    const accountingPort = Number(
      cfg.accountingPort || process.env.RADIUS_ACCT_PORT || 1813,
    );
    const coaPort = Number(cfg.coaPort || process.env.RADIUS_COA_PORT || 3799);
    const healthy = await this.checkTcp(host, authPort);

    let statistics: any = {
      available: false,
      note: 'RADIUS accounting tables not available yet',
    };
    try {
      const authRows = await this.dataSource.query(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN reply = 'Access-Accept' THEN 1 ELSE 0 END) AS accepted FROM radpostauth",
      );
      const acctRows = await this.dataSource.query(
        'SELECT COUNT(*) AS total, SUM(CASE WHEN acctstoptime IS NULL THEN 1 ELSE 0 END) AS active FROM radacct',
      );
      const total = Number(authRows?.[0]?.total || 0);
      const accepted = Number(authRows?.[0]?.accepted || 0);
      statistics = {
        available: true,
        totalRequests: total,
        successfulAuth: accepted,
        failedAuth: Math.max(0, total - accepted),
        successRate: total > 0 ? Number(((accepted / total) * 100).toFixed(1)) : 0,
        activeSessions: Number(acctRows?.[0]?.active || 0),
        accountingRecords: Number(acctRows?.[0]?.total || 0),
      };
    } catch {
      // Tables may not exist before first RADIUS accounting insert
    }

    const nas = await this.nasService.findAll();
    const clients = (nas.devices || []).map((d: any) => ({
      id: d.id,
      name: d.name,
      ip: d.ipAddress,
      status: d.status,
      authPort: d.authPort,
      accountingPort: d.accountingPort,
      sharedSecret: '••••••••',
    }));

    return {
      server: {
        status: healthy ? 'Running' : 'Unreachable',
        host,
        authPort,
        accountingPort,
        coaPort,
        sharedSecret: this.mask(cfg.sharedSecret),
        lastCheckedAt: new Date().toISOString(),
        restart: control,
      },
      statistics,
      clients,
    };
  }

  async updateRadiusSettings(config: any) {
    const { row, value: cfg } = await this.getRawSetting('radius', RADIUS_DEFAULTS);
    let restartRequired = false;

    if (config.authPort !== undefined) {
      cfg.authPort = Number(config.authPort);
      restartRequired = true;
    }
    if (config.accountingPort !== undefined) {
      cfg.accountingPort = Number(config.accountingPort);
      restartRequired = true;
    }
    if (config.coaPort !== undefined) {
      cfg.coaPort = Number(config.coaPort);
      restartRequired = true;
    }
    if (config.sharedSecret !== undefined) {
      const resolved = this.resolveSecret(config.sharedSecret, cfg.sharedSecret);
      if (resolved !== cfg.sharedSecret) {
        cfg.sharedSecret = resolved;
        restartRequired = true;
      }
    }

    await this.saveSetting(row, cfg, 'radius', config?.actorId);
    return {
      success: true,
      message: 'RADIUS settings saved',
      restartRequired,
      settings: await this.getRadiusSettings(),
    };
  }

  async restartRadiusServer(actorId?: number) {
    const { row, value } = await this.getRawSetting('radius_control', {
      requestedAt: null,
      status: 'IDLE',
    });
    value.requestedAt = new Date().toISOString();
    value.status = 'QUEUED';
    value.requestedBy = actorId || null;

    await this.saveSetting(row, value, 'radius_control', actorId);

    return {
      success: true,
      message: 'RADIUS restart queued. Worker will apply it.',
      status: 'QUEUED',
      requestedAt: value.requestedAt,
    };
  }

  // ==================== SYSTEM SETTINGS ====================

  async getSystemSettings() {
    const { value: cfg } = await this.getRawSetting('system', SYSTEM_DEFAULTS);
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const memUsage =
      totalMem > 0 ? Number((((totalMem - freeMem) / totalMem) * 100).toFixed(1)) : 0;
    const cpus = os.cpus().length || 1;
    const load = os.loadavg()[0] || 0;
    const cpuUsage = Number(((load / cpus) * 100).toFixed(1));

    return {
      system: {
        version: process.env.APP_VERSION || '1.0.0',
        environment: process.env.NODE_ENV || 'development',
        debugMode: !!cfg.debugMode,
        logLevel: cfg.logLevel || 'info',
        maintenanceMode: !!cfg.maintenanceMode,
      },
      performance: {
        cpuUsage: `${Math.min(cpuUsage, 100)}%`,
        memoryUsage: `${memUsage}%`,
        diskUsage: 'N/A',
        networkLatency: 'N/A',
        uptimeSeconds: Math.floor(process.uptime()),
      },
      backup: cfg.backup,
    };
  }

  async updateSystemSettings(config: any) {
    const { row, value: cfg } = await this.getRawSetting('system', SYSTEM_DEFAULTS);

    if (config.debugMode !== undefined) cfg.debugMode = !!config.debugMode;
    if (config.logLevel !== undefined) {
      const allowed = ['debug', 'info', 'warn', 'error'];
      if (!allowed.includes(config.logLevel)) {
        throw new BadRequestException(`Invalid logLevel. Allowed: ${allowed.join(', ')}`);
      }
      cfg.logLevel = config.logLevel;
    }
    if (config.maintenanceMode !== undefined) {
      cfg.maintenanceMode = !!config.maintenanceMode;
    }
    if (config.backup) {
      cfg.backup = this.deepMerge(cfg.backup, config.backup);
    }

    await this.saveSetting(row, cfg, 'system', config?.actorId);
    return {
      success: true,
      message: 'System settings updated successfully',
      settings: await this.getSystemSettings(),
    };
  }
}