import {
  Injectable,
  CanActivate,
  ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

export const Roles = (...roles: string[]) => SetMetadata('roles', roles);

const ROLE_HIERARCHY: Record<string, number> = {
  ADMIN: 100,
  MANAGER: 50,
  STAFF: 30,
  NOC: 30,
  COLLECTOR: 20,
  CUSTOMER: 10,
};

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>('roles', [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles || requiredRoles.length === 0) return true;

    const { user } = context.switchToHttp().getRequest();
    if (!user) return false;

    const userRoles: string[] = (user.roles || []).map((r: any) =>
      typeof r === 'string' ? r.toUpperCase() : String(r.name).toUpperCase(),
    );

    if (userRoles.includes('ADMIN')) return true;

    const userMaxLevel = Math.max(
      0,
      ...userRoles.map((r) => ROLE_HIERARCHY[r] || 0),
    );

    return requiredRoles.some((required) => {
      const reqUpper = String(required).toUpperCase();
      if (userRoles.includes(reqUpper)) return true;
      const requiredLevel = ROLE_HIERARCHY[reqUpper] || 0;
      return requiredLevel > 0 && userMaxLevel >= requiredLevel;
    });
  }
}