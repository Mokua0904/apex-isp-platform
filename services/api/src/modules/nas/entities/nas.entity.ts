import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';

@Entity('nas_services')
export class Nas {
    @PrimaryGeneratedColumn()
    id: number;

    @Column()
    name: string;

    @Column({ name: 'ip_address', unique: true })
    ipAddress: string;

    @Column({ nullable: true })
    type?: string;

    @Column({ name: 'zone_id', nullable: true })
    zoneId?: number;

    @Column({ nullable: true })
    locaation?: string;

    @Column({ default: 'OFFLINE' })
    status: string;

    @Column({ name: 'connected_users', default: 0 })
    connectedUsers: number;

    @Column({ name: 'shared_secret', })
    sharedSecret: string;

    @Column({ name: 'auth_port', default: 1812 })
    authPort: number;

    @Column({ name: 'accounting_port', default: 1813 })
    accountingPort: number;

    @Column({ name: 'coa_port', default: 3799})
    caoPort: number;

    @Column({ name: 'api_port', default: 8728})
    apiPort: number;

    @Column({ name: 'api_username', default: 'admin' })
    apiUsername: string;

    @Column({ name: 'api_password', nullable: true })
    apiPassword: string;

    @Column({ name: 'uptime_seconds', default: 0})
    UPtimeSeconds: number;

    @Column({ name: 'cpu_usage', type:'float', default: 0 })
    cpuUsage: number;

    @Column({ name: 'memory_usage', type:'float', default: 0 })
    memoryUsage: number;

    @Column({ name: 'download_mbps', type: 'float', default: 0 })
    downloadMbps: number;

    @Column({ name: 'upload_mbps', type: 'float', default: 0})
    uploadMbps: number;

    @Column({ name: 'log_source_healthy', default: false })
    logSourceHealthy: boolean;

    @Column({ name: 'last_seen', type: 'datetime', nullable: true })
    lastSeen?: Date;

    @CreateDateColumn({ name: 'created_at'})
    createdAt: Date;

    @UpdateDateColumn({ name: 'updated_at'})
    updatedAt: Date;


}