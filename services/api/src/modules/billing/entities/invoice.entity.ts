import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdatedDateColumn } from 'typeorm';

@Entity('invoices')
export class Invoice {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'invoice_number', unique: true })
  invoiceNumber: string;

  @Column({ name: 'customer_id'})
  customerId: number;

  @Column({ name: 'kra_pin', nullable: true })
  kraPin?: string;

  @Column({ name: 'etims_control_code', nullable: true })
  etimsControlCode?: string;


  @Column({ name: 'subtotal', type: 'decimal',precision: 10, scale: 2, default: 0})
  subtotal: number;


  @Column({ name: 'vat_amount', type: 'decimal', precision: 10, scale: 2, default: 0 })
  vatAmount: number; // 16% VAT in kenya 

  
  @Column({ name: 'total_amount', type: 'decimal', precision: 10, scale: 2 })
  totalAmount: number;


  @Column({ name: 'paid_amount', type: 'decimal', precision: 10, scale: 2, default: 0 })
  paidAmount: number;


  @Column({ name: 'balancce_due', type: 'decimal', precision: 10, scale: 2, default: 0 })
  balanceDue: number;

  @Column({ name: 'period_start', type: 'date', nullable: true })
  periodStart?: Date;


  @Column({ name: 'due_date', type: 'date', nullable: true })
  dueDate?: Date;

  @Column({ default: 'UNPAID' })  //unpaid, partial, paid, overdue, void
  status: string;

  @Column({ name: 'payment_method', nullable: true })
  paymentMethod?: string;

  @Column({ name: 'transaction_ref', nullable: true })
  transactionRef?: string;

  @Column({ name: 'collector_id', nullable: true })
  collectorId?: number;

  @Column({ name: 'notes', nullable: true })
  notes?: string;

  @CreateDateColumn({ name: 'created_at' })
  createAt: Date;

  @UpdatedDateColumn({ name: 'updated_at' })
  updatedAt: Date;




}