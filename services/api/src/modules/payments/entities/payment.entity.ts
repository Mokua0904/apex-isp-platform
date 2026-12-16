import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';

@Entity('payments')
export class Payment {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'payment_number', unique: true })
  paymentNumber: string;

  @Column({ name: 'customer_id' })
  customerId: number;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  amount: number;

  @Column({ default: 'PENDING' }) // PENDING, SUCCESS, FAILED
  status: string;

  // --- M-Pesa Specific Fields ---
  @Column({ name: 'phone_number', nullable: true })
  phoneNumber: string;

  @Column({ name: 'merchant_request_id', nullable: true })
  merchantRequestId: string;

  @Column({ name: 'checkout_request_id', nullable: true })
  checkoutRequestId: string;

  @Column({ name: 'mpesa_receipt_number', nullable: true, unique: true })
  mpesaReceiptNumber: string; // Used for idempotency

  @Column({ name: 'failure_reason', nullable: true })
  failureReason: string;

  @Column({ name: 'retry_count', default: 0 })
  retryCount: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}