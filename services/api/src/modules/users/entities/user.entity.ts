import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToMany,
  JoinTable,
  BeforeInsert,
  BeforeUpdate,
} from 'typeorm';
import { Exclude } from 'class-transformer';
import * as bcrypt from 'bcrypt';
import { Role } from './role.entity';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ unique: true })
  email: string;

  @Column({ name: 'password_hash' })
  @Exclude()
  password: string;

  @Column({ name: 'first_name' })
  firstName: string;

  @Column({ name: 'last_name' })
  lastName: string;

  @Column({ nullable: true })
  phone?: string;

  @Column({ name: 'avatar_url', nullable: true })
  avatarUrl?: string;

  @Column({ name: 'is_active', default: true })
  isActive: boolean;

  @Column({ name: 'email_verified_at', type: 'timestamp', nullable: true })
  emailVerifiedAt?: Date;

  @Column({ name: 'last_login_at', type: 'timestamp', nullable: true })
  lastLoginAt?: Date;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;

  @ManyToMany(() => Role, (role) => role.users, { eager: true })
  @JoinTable({
    name: 'user_roles',
    joinColumn: { name: 'user_id', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'role_id', referencedColumnName: 'id' },
  })
  roles: Role[];

  get fullName(): string {
    return `${this.firstName} ${this.lastName}`;
  }

  get isVerified(): boolean {
    return !!this.emailVerifiedAt;
  }

  @BeforeInsert()
  @BeforeUpdate()
  async hashPassword() {
    if (this.password && !/^\$2[aby]\$\d{2}\$/.test(this.password)) {
      this.password = await bcrypt.hash(this.password, 12);
    }
  }

  async validatePassword(password: string): Promise<boolean> {
    if (!this.password) return false;
    return bcrypt.compare(password, this.password);
  }

  hasRole(roleName: string): boolean {
    return (
      this.roles?.some((role) => role.name.toUpperCase() === roleName.toUpperCase()) ||
      false
    );
  }

  hasAnyRole(roleNames: string[]): boolean {
    return (
      this.roles?.some((role) =>
        roleNames.some((n) => n.toUpperCase() === role.name.toUpperCase()),
      ) || false
    );
  }

  hasPermission(permissionName: string): boolean {
    return (
      this.roles?.some((role) =>
        role.permissions?.some((permission) => permission.name === permissionName),
      ) || false
    );
  }

  hasAnyPermission(permissionNames: string[]): boolean {
    return (
      this.roles?.some((role) =>
        role.permissions?.some((permission) =>
          permissionNames.includes(permission.name),
        ),
      ) || false
    );
  }

  getAllPermissions(): string[] {
    const permissions = new Set<string>();
    this.roles?.forEach((role) => {
      role.permissions?.forEach((permission) => {
        permissions.add(permission.name);
      });
    });
    return Array.from(permissions);
  }
}