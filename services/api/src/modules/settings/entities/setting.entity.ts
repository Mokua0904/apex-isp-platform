import { Entity, PrimaryGeneratedColumn, Column, UpdateDateColumn } from 'typeorm';

@Entity('app_settings')
export class Setting {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ unique: true })
  key: string; // sms, email, radius, radius_control, system

  @Column({ default: 'general' })
  category: string;

  @Column({ type: 'json' })
  value: any;

  @Column({ name: 'updated_by', nullable: true })
  updatedBy?: number;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}