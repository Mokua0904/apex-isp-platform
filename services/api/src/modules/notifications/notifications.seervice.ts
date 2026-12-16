import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createHash } from 'crypto';
import { Notification } from './entities/notification.entity';
import { Customer } from '../customers/entities/customer.entity';
import { Ticket } from '../tickets/entities/ticket.entity';
import { SettingsService } from '../settings/settings.service';

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectRepository(Notification)
    private readonly notificationRepo: Repository<Notification>,
    @InjectRepository(Customer)
    private readonly customerRepo: Repository<Customer>,
    @InjectRepository(Ticket)
    private readonly ticketRepo: Repository<Ticket>,
    private readonly settingsService: SettingsService,
  ) {}

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex').slice(0, 16);
  }

  private async resolveCustomer(customerId?: number): Promise<Customer | null> {
    if (!customerId) return null;
    const customer = await this.customerRepo.findOne({ where: { id: customerId } });
    if (!customer) throw new NotFoundException(`Customer ${customerId} not found`);
    return customer;
  }

  private customerPhone(customer: Customer): string | undefined {
    return customer.mpesaPhone || customer.phone;
  }

  private customerName(customer?: Customer | null): string {
    if (!customer) return 'Customer';
    const full = `${customer.firstName || ''} ${customer.lastName || ''}`.trim();
    return full || customer.customerCode || 'Customer';
  }

  // ==================== CORE SEND ====================

  async send(dto: {
    customerId?: number;
    recipient?: string;
    type?: string;
    channel?: string;
    subject?: string;
    message: string;
    templateKey?: string;
    referenceType?: string;
    referenceId?: string;
    dedupeKey?: string;
    scheduledAt?: string | Date;
    allowRetry?: boolean;
  }) {
    if (!dto.message || !dto.message.trim()) {
      throw new BadRequestException('Message is required');
    }

    const channel = (dto.channel || 'SMS').toUpperCase();
    const type = (dto.type || 'GENERAL').toUpperCase();
    const customer = await this.resolveCustomer(dto.customerId);
    const recipient = dto.recipient || (customer ? this.customerPhone(customer) : undefined);

    if (!recipient) {
      throw new BadRequestException('Recipient phone number is required');
    }

    const dayBucket = new Date().toISOString().slice(0, 10);
    const dedupeKey =
      dto.dedupeKey ||
      this.hash(
        `${type}|${dto.customerId || ''}|${recipient}|${dto.referenceType || ''}|${dto.referenceId || ''}|${dto.message}|${type === 'GENERAL' ? dayBucket : ''}`,
      );

    let notification = await this.notificationRepo.findOne({ where: { dedupeKey } });
    let duplicate = false;

    if (notification) {
      if (
        notification.status === 'SENT' ||
        notification.status === 'PENDING' ||
        ((notification.status === 'FAILED' || notification.status === 'SKIPPED') && !dto.allowRetry)
      ) {
        duplicate = true;
        return {
          success: notification.status === 'SENT',
          duplicate,
          notification,
        };
      }

      notification.attempts = (notification.attempts || 0) + 1;
      notification.status = 'PENDING';
      notification.error = null;
      notification.message = dto.message;
      notification.recipient = recipient;
      notification.channel = channel;
      notification.type = type;
      notification.subject = dto.subject ?? notification.subject;
      notification.templateKey = dto.templateKey ?? notification.templateKey;
      notification.referenceType = dto.referenceType ?? notification.referenceType;
      notification.referenceId = dto.referenceId ?? notification.referenceId;
      if (dto.scheduledAt) notification.scheduledAt = new Date(dto.scheduledAt);
    } else {
      notification = this.notificationRepo.create({
        customerId: dto.customerId,
        type,
        channel,
        recipient,
        subject: dto.subject ?? null,
        message: dto.message,
        templateKey: dto.templateKey ?? null,
        referenceType: dto.referenceType ?? null,
        referenceId: dto.referenceId ?? null,
        dedupeKey,
        status: 'PENDING',
        attempts: 1,
        scheduledAt: dto.scheduledAt ? new Date(dto.scheduledAt) : null,
      });
    }

    notification = await this.notificationRepo.save(notification);

    // Scheduled for later — worker will process
    if (notification.scheduledAt && new Date(notification.scheduledAt) > new Date()) {
      return { success: true, duplicate: false, scheduled: true, notification };
    }

    if (channel === 'EMAIL') {
      notification.status = 'SKIPPED';
      notification.provider = 'EMAIL';
      notification.error =
        'Email channel is not enabled in this build; SMS is the agreed notification channel';
      notification = await this.notificationRepo.save(notification);
      return { success: false, duplicate: false, notification };
    }

    if (channel !== 'SMS') {
      notification.status = 'SKIPPED';
      notification.error = `Unsupported channel: ${channel}`;
      notification = await this.notificationRepo.save(notification);
      return { success: false, duplicate: false, notification };
    }

    const result = await this.settingsService.sendSms(recipient, dto.message);

    if (result.success) {
      notification.status = 'SENT';
      notification.provider = result.provider;
      notification.providerMessageId = result.providerMessageId ?? null;
      notification.sentAt = new Date();
      notification.error = null;
    } else {
      notification.status = 'FAILED';
      notification.provider = result.provider;
      notification.error = result.error || 'SMS delivery failed';
    }

    notification = await this.notificationRepo.save(notification);
    return { success: result.success, duplicate, notification };
  }

  // ==================== CONVENIENCE HOOKS ====================

  async sendPaymentConfirmation(dto: {
    customerId: number;
    amount: number;
    paymentNumber?: string;
    invoiceNumber?: string;
    receiptNumber?: string;
    paymentId?: string | number;
  }) {
    const customer = await this.resolveCustomer(dto.customerId);
    const name = this.customerName(customer);
    const ref = dto.paymentNumber || dto.invoiceNumber || dto.paymentId || Date.now().toString();
    const amount = Number(dto.amount || 0).toFixed(2);

    const message =
      `Thank you ${name}. Payment of KES ${amount} received` +
      `${dto.invoiceNumber ? ` for invoice ${dto.invoiceNumber}` : ''}` +
      `${dto.receiptNumber ? `. Receipt: ${dto.receiptNumber}` : ''}. ` +
      `Your Apex ISP service is active.`;

    return this.send({
      customerId: dto.customerId,
      type: 'PAYMENT_CONFIRMATION',
      templateKey: 'payment',
      message,
      referenceType: 'PAYMENT',
      referenceId: String(ref),
      dedupeKey: `PAYMENT_CONFIRMATION|${ref}`,
    });
  }

  async sendExpiryReminder(dto: {
    customerId: number;
    expiryDate: string | Date;
    planName?: string;
    username?: string;
    daysBefore?: number;
  }) {
    const customer = await this.resolveCustomer(dto.customerId);
    const name = this.customerName(customer);
    const expiryStr = new Date(dto.expiryDate).toISOString().slice(0, 10);
    const plan = dto.planName || dto.username || customer?.pppoeUsername || 'your plan';
    const paybill = process.env.MPESA_PAYBILL || 'your M-Pesa Paybill';

    const message = `Dear ${name}, your Apex ISP plan (${plan}) expires on ${expiryStr}. Renew via M-Pesa Paybill ${paybill} to avoid interruption.`;

    return this.send({
      customerId: dto.customerId,
      type: 'EXPIRY_REMINDER',
      templateKey: 'expiryReminder',
      message,
      referenceType: 'SUBSCRIPTION',
      referenceId: dto.username || String(dto.customerId),
      dedupeKey: `EXPIRY_REMINDER|${dto.customerId}|${expiryStr}|${dto.daysBefore ?? ''}`,
    });
  }

  async sendComplaintUpdate(dto: {
    customerId: number;
    ticketId?: number;
    ticketNumber?: string;
    subject?: string;
    status: string;
    note?: string;
  }) {
    const customer = await this.resolveCustomer(dto.customerId);
    const name = this.customerName(customer);
    const ref = dto.ticketNumber || dto.ticketId || 'ticket';
    const notePart = dto.note ? ` Note: ${dto.note}` : '';

    const message = `Dear ${name}, Apex ISP ticket ${ref}${dto.subject ? ` (${dto.subject})` : ''} is now ${dto.status}.${notePart}`;
    const noteHash = dto.note ? this.hash(dto.note) : '';

    return this.send({
      customerId: dto.customerId,
      type: 'COMPLAINT_UPDATE',
      templateKey: 'complaintUpdate',
      message,
      referenceType: 'TICKET',
      referenceId: String(ref),
      dedupeKey: `COMPLAINT_UPDATE|${ref}|${dto.status}|${noteHash}`,
    });
  }

  async notifyTicketUpdate(ticketId: number, status?: string, note?: string) {
    const ticket = await this.ticketRepo.findOne({ where: { id: ticketId } });
    if (!ticket) throw new NotFoundException('Ticket not found');

    return this.sendComplaintUpdate({
      customerId: ticket.customerId,
      ticketId: ticket.id,
      ticketNumber: ticket.ticketNumber,
      subject: ticket.subject,
      status: status || ticket.status,
      note,
    });
  }

  async sendWelcome(dto: {
    customerId: number;
    username?: string;
    planName?: string;
    portalUrl?: string;
  }) {
    const customer = await this.resolveCustomer(dto.customerId);
    const name = this.customerName(customer);
    const username = dto.username || customer?.pppoeUsername || '';

    const message =
      `Welcome ${name} to Apex ISP!` +
      `${username ? ` Username: ${username}.` : ''}` +
      `${dto.planName ? ` Plan: ${dto.planName}.` : ''} ` +
      `Manage your account: ${dto.portalUrl || 'customer portal'}.`;

    return this.send({
      customerId: dto.customerId,
      type: 'WELCOME',
      templateKey: 'welcome',
      message,
      referenceType: 'CUSTOMER',
      referenceId: String(dto.customerId),
      dedupeKey: `WELCOME|${dto.customerId}`,
    });
  }

  async sendSuspension(dto: { customerId: number; username?: string; reason?: string }) {
    const customer = await this.resolveCustomer(dto.customerId);
    const name = this.customerName(customer);
    const username = dto.username || customer?.pppoeUsername || '';
    const message = `Dear ${name}, your Apex ISP service${username ? ` (${username})` : ''} has been suspended${dto.reason ? `: ${dto.reason}` : ' due to non-payment'}. Pay via M-Pesa to reactivate.`;
    const today = new Date().toISOString().slice(0, 10);

    return this.send({
      customerId: dto.customerId,
      type: 'SUSPENSION',
      templateKey: 'suspension',
      message,
      referenceType: 'SUBSCRIPTION',
      referenceId: username || String(dto.customerId),
      dedupeKey: `SUSPENSION|${dto.customerId}|${today}`,
    });
  }

  async sendReactivation(dto: { customerId: number; username?: string; paymentRef?: string }) {
    const customer = await this.resolveCustomer(dto.customerId);
    const name = this.customerName(customer);
    const username = dto.username || customer?.pppoeUsername || '';
    const message = `Welcome back ${name}! Your Apex ISP service${username ? ` (${username})` : ''} has been reactivated.`;
    const ref = dto.paymentRef || new Date().toISOString().slice(0, 10);

    return this.send({
      customerId: dto.customerId,
      type: 'REACTIVATION',
      templateKey: 'reactivation',
      message,
      referenceType: 'SUBSCRIPTION',
      referenceId: username || String(dto.customerId),
      dedupeKey: `REACTIVATION|${dto.customerId}|${ref}`,
    });
  }

  // ==================== QUERIES & RETRY ====================

  async findAll(query: any) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 20;
    const where: any = {};

    if (query.status) where.status = query.status;
    if (query.type) where.type = query.type;
    if (query.channel) where.channel = query.channel;
    if (query.customerId) where.customerId = Number(query.customerId);

    const [notifications, total] = await this.notificationRepo.findAndCount({
      where,
      skip: (page - 1) * limit,
      take: limit,
      order: { createdAt: 'DESC' },
    });

    return { notifications, total, page, limit };
  }

  async findOne(id: number) {
    const notification = await this.notificationRepo.findOne({ where: { id } });
    if (!notification) throw new NotFoundException('Notification not found');
    return notification;
  }

  async getCustomerNotifications(customerId: number) {
    const notifications = await this.notificationRepo.find({
      where: { customerId },
      order: { createdAt: 'DESC' },
    });
    return { customerId, total: notifications.length, notifications };
  }

  async retry(id: number) {
    const notification = await this.notificationRepo.findOne({ where: { id } });
    if (!notification) throw new NotFoundException('Notification not found');
    if (notification.status === 'SENT') {
      return { success: true, message: 'Notification already sent', notification };
    }
    if (notification.attempts >= 5) {
      return { success: false, message: 'Max retry attempts reached', notification };
    }

    return this.send({
      customerId: notification.customerId,
      recipient: notification.recipient,
      type: notification.type,
      channel: notification.channel,
      subject: notification.subject || undefined,
      message: notification.message,
      templateKey: notification.templateKey || undefined,
      referenceType: notification.referenceType || undefined,
      referenceId: notification.referenceId || undefined,
      dedupeKey: notification.dedupeKey,
      allowRetry: true,
    });
  }

  async getSummary() {
    const rows = await this.notificationRepo.find();
    let sent = 0;
    let failed = 0;
    let pending = 0;
    let skipped = 0;

    for (const n of rows) {
      if (n.status === 'SENT') sent++;
      else if (n.status === 'FAILED') failed++;
      else if (n.status === 'PENDING') pending++;
      else if (n.status === 'SKIPPED') skipped++;
    }

    return { total: rows.length, sent, failed, pending, skipped };
  }
}