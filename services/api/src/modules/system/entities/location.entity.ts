import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';

@Entity('locations')
export class Location {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ unique: true })
  code: string; // e.g. ZN-ROSHANGATE

  @Column()
  name: string; // e.g. Roshangate, Osmanpura, Padagaon, Satara

  @Column({ default: 'ZONE' }) // ZONE, ESTATE, SUB_COUNTY
  type: string;

  @Column({ nullable: true })
  address?: string;

  @Column({ nullable: true })
  city?: string;

  @Column({ nullable: true })
  county?: string; // Kenyan county e.g. Mombasa, Nairobi, Kisumu

  @Column({ name: 'sub_county', nullable: true })
  subCounty?: string;

  @Column({ default: 'Kenya' })
  country: string;

  @Column({ name: 'is_active', default: true })
  isActive: boolean;

  @Column({ name: 'deactivated_at', type: 'datetime', nullable: true })
  deactivatedAt?: Date;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}