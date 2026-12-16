import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('customers')
export class Customer {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'customer_code', unique: true })
  customerCode: string;

  @Column({ name: 'first_name', nullable: true })
  firstName?: string;

  @Column({ name: 'last_name', nullable: true })
  lastName?: string;

  @Column({ nullable: true })
  email?: string;

  @Column({ nullable: true })
  phone?: string;

  @Column({ name: 'national_id', nullable: true })
  nationalId?: string;

  @Column({ name: 'kra_pin', nullable: true })
  kraPin?: string;

  @Column({ name: 'zone_id', nullable: true })
  zoneId?: number;

  @Column({ name: 'mpesa_phone', nullable: true })
  mpesaPhone?: string;

  @Column({ name: 'physical_address', nullable: true })
  physicalAddress?: string;

  @Column({ name: 'gps_coordinates', nullable: true })
  gpsCoordinates?: string;

  @Column({ name: 'pppoe_username', unique: true, nullable: true })
  pppoeUsername?: string; // links to MikroTik/RADIUS

  @Column({ default: 'PENDING' })
  status: string;

  @Column({ name: 'network_status', default: 'OFFLINE' })
  networkStatus: string;

  @Column({ name: 'document_url', nullable: true })
  documentUrl?: string; // uploaded ID/KYC document path

  // --- Customer portal authentication ---
  @Column({ name: 'password_hash', nullable: true, select: false })
  passwordHash?: string;

  @Column({ name: 'reset_token_hash', nullable: true, select: false })
  resetTokenHash?: string;

  @Column({
    name: 'reset_token_expires_at',
    type: 'datetime',
    nullable: true,
    select: false,
  })
  resetTokenExpiresAt?: Date;

  @Column({ name: 'last_login_at', type: 'datetime', nullable: true })
  lastLoginAt?: Date;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}