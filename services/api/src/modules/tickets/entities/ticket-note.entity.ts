import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

@Entity('ticket_notes')
export class TicketNote {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'ticket_id' })
  ticketId: number;

  @Column({ name: 'author_id', nullable: true })
  authorId?: number;

  @Column({ name: 'author_type', default: 'STAFF' }) // CUSTOMER, STAFF, SYSTEM
  authorType: string;

  @Column({ type: 'text' })
  note: string;

  @Column({ name: 'is_internal', default: true })
  isInternal: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}