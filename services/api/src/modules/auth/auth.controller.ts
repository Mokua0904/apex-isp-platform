import {
  Controller,
  Post,
  Get,
  Body,
  UseGuards,
  Request,
  Req,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBody } from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { LocalAuthGuard } from './guards/local-auth.guard';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  @UseGuards(LocalAuthGuard)
  @ApiOperation({ summary: 'Admin/Staff login' })
  @ApiResponse({ status: 200, description: 'Login successful' })
  @ApiResponse({ status: 401, description: 'Invalid credentials or account locked' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        email: { type: 'string', example: 'admin@apexisp.co.ke' },
        password: { type: 'string', example: 'ChangeMe123!' },
      },
    },
  })
  async login(@Request() req: any) {
    return this.authService.login(req.user, {
      ip: req.ip,
      userAgent: req.headers?.['user-agent'],
    });
  }

  @Post('refresh')
  @ApiOperation({ summary: 'Rotate refresh token and issue new access token' })
  async refresh(@Body() body: any, @Req() req: any) {
    return this.authService.refresh(body?.refresh_token, {
      ip: req.ip,
      userAgent: req.headers?.['user-agent'],
    });
  }

  @Post('logout')
  @ApiOperation({ summary: 'User logout (revokes refresh token)' })
  async logout(@Body() body: any) {
    return this.authService.logout(body?.refresh_token);
  }

  @Post('forgot-password')
  @ApiOperation({ summary: 'Request password reset token' })
  async forgotPassword(@Body() body: any) {
    return this.authService.forgotPassword(body?.email);
  }

  @Post('reset-password')
  @ApiOperation({ summary: 'Reset password using recovery token' })
  async resetPassword(@Body() body: any) {
    return this.authService.resetPassword(body?.token, body?.newPassword);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  @ApiOperation({ summary: 'Get current authenticated user profile' })
  async me(@Request() req: any) {
    return req.user;
  }

  @UseGuards(JwtAuthGuard)
  @Post('change-password')
  @ApiOperation({ summary: 'Change current user password' })
  async changePassword(@Request() req: any, @Body() body: any) {
    return this.authService.changePassword(
      req.user.id,
      body?.currentPassword,
      body?.newPassword,
    );
  }
}