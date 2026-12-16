import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

@Entity('refresh_tokens')
export class RefreshToken {
  @PrimaryGeneratedColumn()
  id: number;

  @Index()
  @Column({ name: 'user_id' })
  userId: number;

  @Column({ name: 'token_hash', unique: true })
  tokenHash: string;

  @Column({ name: 'expires_at', type: 'datetime' })
  expiresAt: Date;

  @Column({ name: 'revoked_at', type: 'datetime', nullable: true })
  revokedAt?: Date | null;

  @Column({ name: 'replaced_by_hash', nullable: true })
  replacedByHash?: string | null;

  @Column({ name: 'user_agent', nullable: true })
  userAgent?: string | null;

  @Column({ nullable: true })
  ip?: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}