import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

@Entity('notification_outcomes')
export class NotificationOutcome {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ default: 'SMS' }) // SMS, EMAIL
  channel: string;

  @Column() // TWILIO, AFRICASTALKING, HTTP, SMTP
  provider: string;

  @Column()
  recipient: string;

  @Column({ name: 'message_hash', unique: true })
  messageHash: string; // Prevents duplicate notices

  @Column({ default: 'PENDING' }) // PENDING, SENT, FAILED
  status: string;

  @Column({ name: 'provider_message_id', nullable: true })
  providerMessageId?: string;

  @Column({ type: 'text', nullable: true })
  error?: string;

  @Column({ default: 1 })
  attempts: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}