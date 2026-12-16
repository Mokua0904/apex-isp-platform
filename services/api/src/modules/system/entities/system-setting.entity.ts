import { Entity, PrimaryGeneratedColumn, Column, UpdateDateColumn } from 'typeorm';

@Entity('system_settings')
export class SystemSetting {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_name', default: 'Apex ISP' })
  companyName: string;

  @Column({ name: 'kra_pin', nullable: true })
  kraPin?: string;

  @Column({ name: 'vat_rate', type: 'float', default: 16.0 })
  vatRate: number; // Kenya standard VAT %

  @Column({ default: 'KES' })
  currency: string;

  @Column({ name: 'mpesa_paybill', nullable: true })
  mpesaPaybill?: string;

  @Column({ name: 'sms_sender_id', default: 'APEXISP' })
  smsSenderId: string;

  @Column({ name: 'grace_period_days', default: 1 })
  gracePeriodDays: number; // Requirement #07: early/late-renewal rules

  @Column({ name: 'nat_log_retention_days', default: 90 })
  natLogRetentionDays: number; // Requirement #15: retention settings

  @Column({ name: 'support_phone', nullable: true })
  supportPhone?: string;

  @Column({ name: 'company_address', nullable: true })
  companyAddress?: string;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}