import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { AuthService } from '../auth.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey:
        configService.get<string>('auth.jwtSecret') ||
        process.env.JWT_SECRET ||
        'apex-isp-dev-secret-change-me',
    });
  }

  async validate(payload: any) {
    const user: any = await this.authService.validateToken(payload);

    // Normalize roles to names (User entity returns Role[] objects)
    const roleNames: string[] = (user.roles || []).map((r: any) =>
      typeof r === 'string' ? r : r.name,
    );

    // Normalize permissions (payload has array; entity has method)
    const permissions: string[] =
      typeof user.getAllPermissions === 'function'
        ? user.getAllPermissions()
        : Array.isArray(user.permissions)
          ? user.permissions
          : [];

    return {
      ...user,
      roles: roleNames,
      permissions,
    };
  }
}