import {
  Injectable,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class LocalAuthGuard extends AuthGuard('local') {
  handleRequest(err: any, user: any, info: any, _context: ExecutionContext) {
    if (err) throw err;
    if (!user) throw new UnauthorizedException('Invalid credentials');
    return user;
  }
}