import { Injectable, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, LessThan } from 'typeorm';
import { Invoice } from './entities/invoice.entity';
import { BillingAudit } from './entities/billing-audit.entity';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    @InjectRepository(Invoice)
    private readonly invoiceRepo: Repository<Invoice>,
    @InjectRepository(BillingAudit)
    private readonly auditRepo: Repository<BillingAudit>,
    private readonly subscriptionsService: SubscriptionsService,
  ) {}

  // 1. List invoices with filters (status, customer, overdue)
  async findAll(query: any) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 20;
    const where: any = {};

    if (query.status) where.status = query.status;
    if (query.customerId) where.customerId = Number(query.customerId);

    const [invoices, total] = await this.invoiceRepo.findAndCount({
      where,
      skip: (page - 1) * limit,
      take: limit,
      order: { createdAt: 'DESC' },
    });

    return { invoices, total, page, limit };
  }

  async findOne(id: number) {
    const invoice = await this.invoiceRepo.findOne({ where: { id } });
    if (!invoice) throw new NotFoundException('Invoice not found');
    const audits = await this.auditRepo.find({
      where: { invoiceId: id },
      order: { createdAt: 'DESC' },
    });
    return { ...invoice, audits };
  }

  // 2. Generate Invoice with 16% Kenyan VAT
  async createInvoice(dto: {
    customerId: number;
    subtotal: number;
    kraPin?: string;
    dueDate?: string;
    periodStart?: string;
    periodEnd?: string;
    notes?: string;
  }) {
    if (!dto.customerId || !dto.subtotal || dto.subtotal <= 0) {
      throw new BadRequestException('Valid customerId and subtotal are required');
    }

    const subtotal = Number(dto.subtotal);
    const vatAmount = Number((subtotal * 0.16).toFixed(2)); // 16% VAT
    const totalAmount = Number((subtotal + vatAmount).toFixed(2));

    const invoiceNumber = `APX-INV-${Date.now().toString().slice(-6)}`;
    const dueDate = dto.dueDate
      ? new Date(dto.dueDate)
      : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // Default 7 days

    const invoice = this.invoiceRepo.create({
      invoiceNumber,
      customerId: dto.customerId,
      kraPin: dto.kraPin,
      subtotal,
      vatAmount,
      totalAmount,
      paidAmount: 0,
      balanceDue: totalAmount,
      dueDate,
      periodStart: dto.periodStart ? new Date(dto.periodStart) : undefined,
      periodEnd: dto.periodEnd ? new Date(dto.periodEnd) : undefined,
      status: 'UNPAID',
      notes: dto.notes,
    });

    const saved = await this.invoiceRepo.save(invoice);
    await this.logAudit(saved.id, 'INVOICE_CREATED', null, 'UNPAID', totalAmount, invoiceNumber);
    return saved;
  }

  // 3. Record Offline Payment (Cash, M-Pesa Manual, Bank) — Requirement #11
  async recordOfflinePayment(
    invoiceId: number,
    dto: { amount: number; method: string; reference: string; collectorId?: number },
  ) {
    const invoice = await this.invoiceRepo.findOne({ where: { id: invoiceId } });
    if (!invoice) throw new NotFoundException('Invoice not found');
    if (invoice.status === 'PAID' || invoice.status === 'VOID') {
      throw new BadRequestException(`Invoice is already ${invoice.status}`);
    }
    if (!dto.amount || dto.amount <= 0) {
      throw new BadRequestException('Payment amount must be positive');
    }

    const prevStatus = invoice.status;
    const newPaid = Number((Number(invoice.paidAmount) + Number(dto.amount)).toFixed(2));
    const newBalance = Number((Number(invoice.totalAmount) - newPaid).toFixed(2));

    invoice.paidAmount = newPaid;
    invoice.balanceDue = Math.max(0, newBalance);
    invoice.paymentMethod = dto.method;
    invoice.transactionRef = dto.reference;
    invoice.collectorId = dto.collectorId;
    invoice.status = invoice.balanceDue <= 0 ? 'PAID' : 'PARTIAL';

    await this.invoiceRepo.save(invoice);
    await this.logAudit(
      invoice.id,
      'PAYMENT_RECORDED',
      prevStatus,
      invoice.status,
      Number(dto.amount),
      dto.reference,
      dto.collectorId,
    );

    // If fully paid, renew subscription and reactivate MikroTik
    if (invoice.status === 'PAID') {
      try {
        await this.subscriptionsService.renewSubscription(invoice.customerId);
      } catch (err) {
        this.logger.warn(`Invoice paid, but subscription renewal skipped: ${err.message}`);
      }
    }

    return invoice;
  }

  // 4. Audit Trail Correction / Void (Requirement #11)
  async correctInvoice(invoiceId: number, actorId: number, reason: string, newStatus?: string) {
    const invoice = await this.invoiceRepo.findOne({ where: { id: invoiceId } });
    if (!invoice) throw new NotFoundException('Invoice not found');

    const prevStatus = invoice.status;
    if (newStatus) invoice.status = newStatus;
    await this.invoiceRepo.save(invoice);

    await this.logAudit(invoiceId, 'CORRECTION', prevStatus, invoice.status, undefined, undefined, actorId, reason);
    return invoice;
  }

  // 5. Overdue Check + Auto-Suspend via Subscriptions
  async processOverdueInvoices() {
    const today = new Date();
    const overdue = await this.invoiceRepo.find({
      where: {
        dueDate: LessThan(today),
        status: 'UNPAID',
      },
    });

    for (const inv of overdue) {
      inv.status = 'OVERDUE';
      await this.invoiceRepo.save(inv);
      await this.logAudit(inv.id, 'OVERDUE_SUSPEND', 'UNPAID', 'OVERDUE');

      try {
        await this.subscriptionsService.checkExpiredSubscriptions();
      } catch (err) {
        this.logger.warn(`Suspend trigger failed for invoice ${inv.id}: ${err.message}`);
      }
    }

    return { overdueCount: overdue.length };
  }

  // 6. Dashboard Summary
  async getSummary() {
    const all = await this.invoiceRepo.find();
    let collected = 0;
    let pending = 0;
    let overdue = 0;

    for (const inv of all) {
      collected += Number(inv.paidAmount || 0);
      if (inv.status === 'UNPAID' || inv.status === 'PARTIAL') {
        pending += Number(inv.balanceDue || 0);
      } else if (inv.status === 'OVERDUE') {
        overdue += Number(inv.balanceDue || 0);
      }
    }

    return {
      totalInvoices: all.length,
      totalCollected: Number(collected.toFixed(2)),
      totalPending: Number(pending.toFixed(2)),
      totalOverdue: Number(overdue.toFixed(2)),
    };
  }

  private async logAudit(
    invoiceId: number,
    action: string,
    previousStatus?: string,
    newStatus?: string,
    amount?: number,
    reference?: string,
    actorId?: number,
    reason?: string,
  ) {
    const audit = this.auditRepo.create({
      invoiceId,
      action,
      previousStatus,
      newStatus,
      amount,
      reference,
      actorId,
      reason,
    });
    await this.auditRepo.save(audit);
  }
}