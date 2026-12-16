import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDataColumn }from 'typeorm';

@Entity('subscriptions')
export class subscription {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'customer_id' })
  customerId: number;

  @Column({ name: 'plan_id' })
  planId: number;

  @Column({ unique: true })
  username: string;

  @Column({ default: 'ACTIVE' }) //ACTIVE,EXPIRED, SUSPENDED
  status: string;

  @Column({ name: 'expiry_date', type: 'datetime', nullable: true })
  expiryDate: Date;

  @Column({ name: 'data_used_mb', type: 'float', default: 0})
  dataUsedMb: number;

  @CreateDateColumn({ name: 'created_at'})
  createdAt: Date;

  @UpdateDataColumn({ name: 'updated_at'})
  updatedAt: Date;
  
}