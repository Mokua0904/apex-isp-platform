import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

@Entity('nat_logs')
@Index(['timestamp'])
@Index(['srcIp'])
@Index(['translatedIp'])
@Index(['matchedUsername'])
export class NatLog {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'source_id', nullable: true })
  sourceId?: number;

  @Column({ name: 'nas_id', nullable: true })
  nasId?: number;

  @Column({ type: 'text' })
  rawRecord: string;

  @Column({ name: 'parse_status', default: 'PARSED' }) // PARSED, PARTIAL, UNPARSED
  parseStatus: string;

  @Column({ type: 'datetime' })
  timestamp: Date;

  @Column({ nullable: true })
  protocol?: string;

  @Column({ name: 'src_ip', nullable: true })
  srcIp?: string;

  @Column({ name: 'src_port', nullable: true })
  srcPort?: number;

  @Column({ name: 'dst_ip', nullable: true })
  dstIp?: string;

  @Column({ name: 'dst_port', nullable: true })
  dstPort?: number;

  @Column({ name: 'translated_ip', nullable: true })
  translatedIp?: string;

  @Column({ name: 'translated_port', nullable: true })
  translatedPort?: number;

  @Column({ name: 'interface_in', nullable: true })
  interfaceIn?: string;

  @Column({ name: 'interface_out', nullable: true })
  interfaceOut?: string;

  @Column({ name: 'nat_rule', nullable: true })
  natRule?: string;

  @Column({ nullable: true })
  action?: string;

  @Column({ name: 'match_status', default: 'UNMATCHED' }) // MATCHED, UNMATCHED, AMBIGUOUS
  matchStatus: string;

  @Column({ name: 'matched_username', nullable: true })
  matchedUsername?: string;

  @Column({ name: 'customer_id', nullable: true })
  customerId?: number;

  @Column({ name: 'acct_session_id', nullable: true })
  acctSessionId?: string;

  @Column({ name: 'ambiguity_reason', type: 'text', nullable: true })
  ambiguityReason?: string;

  @Column({ name: 'match_candidates', type: 'json', nullable: true })
  matchCandidates?: any;

  @CreateDateColumn({ name: 'ingested_at' })
  ingestedAt: Date;
}