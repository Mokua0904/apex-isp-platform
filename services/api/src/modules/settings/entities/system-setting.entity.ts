import { Entity, PrimaryGeneratedColumn, Column, UpdateDateColumn } from 'typeorm';

@Entity('system_settings')
export class SystemSetting {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_name', default: 'Apex ISP' })
  companyName: string;

  @Column({ name: 'company_email', nullable: true })
  companyEmail?: string;

  @Column({ name: 'company_website', nullable: true })
  companyWebsite?: string;

  @Column({ name: 'logo_url', nullable: true })
  logoUrl?: string;

  @Column({ name: 'company_address', nullable: true })
  companyAddress?: string;

  @Column({ name: 'support_phone', nullable: true })
  supportPhone?: string;

  @Column({ name: 'kra_pin', nullable: true })
  kraPin?: string;

  @Column({ name: 'vat_rate', type: 'float', default: 16.0 })
  vatRate: number;

  @Column({ name: 'tax_enabled', default: true })
  taxEnabled: boolean;

  @Column({ default: 'KES' })
  currency: string;

  @Column({ name: 'mpesa_paybill', nullable: true })
  mpesaPaybill?: string;

  @Column({ name: 'sms_sender_id', default: 'APEXISP' })
  smsSenderId: string;

  @Column({ default: 'Africa/Nairobi' })
  timezone: string;

  @Column({ default: 'en' })
  language: string;

  @Column({ name: 'invoice_prefix', default: 'APX-INV' })
  invoicePrefix: string;

  @Column({ name: 'invoice_due_days', default: 7 })
  invoiceDueDays: number;

  @Column({ name: 'late_fee_percent', type: 'float', default: 0 })
  lateFeePercent: number;

  @Column({ name: 'grace_period_days', default: 1 })
  gracePeriodDays: number;

  @Column({ name: 'auto_suspend', default: true })
  autoSuspend: boolean;

  @Column({ name: 'nat_log_retention_days', default: 90 })
  natLogRetentionDays: number;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}