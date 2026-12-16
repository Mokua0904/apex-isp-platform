
import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';

@Entity('tickets')
export class Ticket {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'ticket_number', unique: true })
  ticketNumber: string;

  @Column({ name: 'customer_id' })
  customerId: number;

  @Column({ name: 'zone_id', nullable: true })
  zoneId?: number;

  @Column()
  subject: string;

  @Column({ type: 'text' })
  description: string;

  @Column({ default: 'GENERAL' }) // NO_INTERNET, SLOW_SPEED, BILLING, RELOCATION, GENERAL
  category: string;

  @Column({ default: 'MEDIUM' }) // LOW, MEDIUM, HIGH, CRITICAL
  priority: string;

  @Column({ default: 'OPEN' }) // OPEN, IN_PROGRESS, RESOLVED, CLOSED
  status: string;

  // --- STAFF ASSIGNMENT & SLA (Requirement #13) ---
  @Column({ name: 'assigned_staff_id', nullable: true })
  assignedStaffId?: number;

  @Column({ name: 'sla_due_at', type: 'datetime', nullable: true })
  slaDueAt?: Date;

  @Column({ name: 'resolved_at', type: 'datetime', nullable: true })
  resolvedAt?: Date;

  @Column({ name: 'resolution_summary', type: 'text', nullable: true })
  resolutionSummary?: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}