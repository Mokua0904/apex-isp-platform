import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';

@Entity('nat_log_sources')
export class NatLogSource {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ unique: true })
  name: string;

  @Column({ default: 'MIKROTIK_SYSLOG' }) // MIKROTIK_SYSLOG, CSV, JSON
  format: string;

  @Column({ name: 'nas_id', nullable: true })
  nasId?: number;

  @Column({ name: 'expected_interval_seconds', default: 300 })
  expectedIntervalSeconds: number;

  @Column({ name: 'last_seen_at', type: 'datetime', nullable: true })
  lastSeenAt?: Date;

  @Column({ name: 'last_record_count', default: 0 })
  lastRecordCount: number;

  @Column({ type: 'text', nullable: true })
  lastError?: string;

  @Column({ name: 'is_healthy', default: false })
  isHealthy: boolean;

  @Column({ name: 'retention_days', nullable: true })
  retentionDays?: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}