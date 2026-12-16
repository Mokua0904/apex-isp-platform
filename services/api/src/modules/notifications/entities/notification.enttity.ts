import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';

@Entity('notifications')
export class Notification {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'customer_id', nullable: true })
  customerId?: number;

  @Column({ default: 'GENERAL' })
  type: string; // WELCOME, PAYMENT_CONFIRMATION, EXPIRY_REMINDER, COMPLAINT_UPDATE, SUSPENSION, REACTIVATION, GENERAL

  @Column({ default: 'SMS' })
  channel: string; // SMS, EMAIL

  @Column()
  recipient: string;

  @Column({ nullable: true })
  subject?: string | null;

  @Column({ type: 'text' })
  message: string;

  @Column({ name: 'template_key', nullable: true })
  templateKey?: string | null;

  @Column({ name: 'reference_type', nullable: true })
  referenceType?: string | null; // PAYMENT, INVOICE, SUBSCRIPTION, TICKET, CUSTOMER

  @Column({ name: 'reference_id', nullable: true })
  referenceId?: string | null;

  @Column({ name: 'dedupe_key', unique: true })
  dedupeKey: string;

  @Column({ default: 'PENDING' })
  status: string; // PENDING, SENT, FAILED, SKIPPED

  @Column({ nullable: true })
  provider?: string | null;

  @Column({ name: 'provider_message_id', nullable: true })
  providerMessageId?: string | null;

  @Column({ type: 'text', nullable: true })
  error?: string | null;

  @Column({ default: 0 })
  attempts: number;

  @Column({ name: 'scheduled_at', type: 'datetime', nullable: true })
  scheduledAt?: Date | null;

  @Column({ name: 'sent_at', type: 'datetime', nullable: true })
  sentAt?: Date | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}