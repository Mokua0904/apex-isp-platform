import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

@Entity('zone_histories')
export class ZoneHistory {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'zone_id' })
  zoneId: number;

  @Column({ name: 'previous_name', nullable: true })
  previousName?: string;

  @Column({ name: 'new_name', nullable: true })
  newName?: string;

  @Column()
  action: string; // CREATED, RENAMED, DEACTIVATED, REACTIVATED

  @Column({ name: 'actor_id', nullable: true })
  actorId?: number;

  @Column({ type: 'text', nullable: true })
  reason?: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}