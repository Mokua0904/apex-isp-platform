import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

@Entity('billing_audits')
export class BillingAudit {
    @PrimaryGeneratedColumn()
    id: number;

    @Column({ name: 'invoice_id' })
    invoiceId: number;

    @Column({ name: 'action' })
    action: string;

    @Column({ name: 'actor_id', nullable: true })
    actorId?: number;

    @Column({ name: 'previous_status', nullable: true })
    previousStatus?: string;

    @Column({ name: 'new_status', nullable: true })
    newStatus?: string;

    @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
    amount?: number;

    @Column({ name: 'reference', nullable: true })
    reference?: string;

    @Column({ type: 'text', nullable: true })
    reason?: string;

    @CreateDateColumn({ name: 'created_at' })
    createdAt: Date;
}