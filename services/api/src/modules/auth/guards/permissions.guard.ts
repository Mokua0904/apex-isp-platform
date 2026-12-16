import {
  Injectable,
  CanActivate,
  ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

export const Permissions = (...permissions: string[]) =>
  SetMetadata('permissions', permissions);

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(
      'permissions',
      [context.getHandler(), context.getClass()],
    );

    if (!requiredPermissions || requiredPermissions.length === 0) return true;

    const { user } = context.switchToHttp().getRequest();
    if (!user) return false;

    let permissions: string[] = [];
    if (Array.isArray(user.permissions)) {
      permissions = user.permissions;
    } else if (typeof user.getAllPermissions === 'function') {
      permissions = user.getAllPermissions();
    }

    const userRoles: string[] = (user.roles || []).map((r: any) =>
      typeof r === 'string' ? r.toUpperCase() : String(r.name).toUpperCase(),
    );

    if (userRoles.includes('ADMIN') || permissions.includes('*')) return true;

    const lowerPerms = permissions.map((p) => String(p).toLowerCase());

    return requiredPermissions.some((permission) =>
      lowerPerms.includes(String(permission).toLowerCase()),
    );
  }
}