import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  UseInterceptors,
  ParseIntPipe,
  ClassSerializerInterceptor,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { UsersService } from './users.service';
import { RolesService } from './roles.service';
import { PermissionsService } from './permissions.service';
import { User } from './entities/user.entity';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard, Roles } from '../auth/guards/roles.guard';

@ApiTags('Users')
@Controller('users')
@UseGuards(JwtAuthGuard, RolesGuard)
@UseInterceptors(ClassSerializerInterceptor)
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @Roles('ADMIN', 'MANAGER')
  @ApiOperation({ summary: 'Get all users (Admin/Manager)' })
  async findAll(@Query() query: any): Promise<User[]> {
    return this.usersService.findAll(query);
  }

  @Get(':id')
  @Roles('ADMIN', 'MANAGER')
  @ApiOperation({ summary: 'Get user by ID' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async findById(@Param('id', ParseIntPipe) id: number): Promise<User> {
    return this.usersService.findById(id);
  }

  @Post()
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Create staff/admin user' })
  async create(@Body() dto: any): Promise<User> {
    return this.usersService.create(dto);
  }

  @Put(':id')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Update user' })
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: any,
  ): Promise<User> {
    return this.usersService.update(id, dto);
  }

  @Put(':id/roles')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Assign roles to user' })
  async assignRoles(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
  ): Promise<User> {
    return this.usersService.assignRoles(id, body?.roleIds, body?.roleNames);
  }

  @Put(':id/status')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Activate/deactivate user' })
  async setStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
  ): Promise<User> {
    const isActive = body?.isActive === true || body?.isActive === 'true';
    return this.usersService.setActive(id, isActive);
  }

  @Delete(':id')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Delete user' })
  async remove(@Param('id', ParseIntPipe) id: number) {
    await this.usersService.delete(id);
    return { success: true, message: 'User deleted successfully' };
  }
}

@ApiTags('Roles')
@Controller('roles')
@UseGuards(JwtAuthGuard, RolesGuard)
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  @Get()
  @Roles('ADMIN', 'MANAGER')
  async findAll() {
    return this.rolesService.findAll();
  }

  @Get(':id')
  @Roles('ADMIN', 'MANAGER')
  async findById(@Param('id', ParseIntPipe) id: number) {
    return this.rolesService.findById(id);
  }

  @Post()
  @Roles('ADMIN')
  async create(@Body() dto: any) {
    return this.rolesService.create(dto);
  }

  @Put(':id')
  @Roles('ADMIN')
  async update(@Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    return this.rolesService.update(id, dto);
  }

  @Put(':id/permissions')
  @Roles('ADMIN')
  async assignPermissions(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
  ) {
    return this.rolesService.assignPermissions(
      id,
      body?.permissionIds,
      body?.permissionNames,
    );
  }

  @Delete(':id')
  @Roles('ADMIN')
  async remove(@Param('id', ParseIntPipe) id: number) {
    await this.rolesService.delete(id);
    return { success: true, message: 'Role deleted successfully' };
  }
}

@ApiTags('Permissions')
@Controller('permissions')
@UseGuards(JwtAuthGuard, RolesGuard)
export class PermissionsController {
  constructor(private readonly permissionsService: PermissionsService) {}

  @Get()
  @Roles('ADMIN', 'MANAGER')
  async findAll() {
    return this.permissionsService.findAll();
  }

  @Get(':id')
  @Roles('ADMIN', 'MANAGER')
  async findById(@Param('id', ParseIntPipe) id: number) {
    return this.permissionsService.findById(id);
  }

  @Post()
  @Roles('ADMIN')
  async create(@Body() dto: any) {
    return this.permissionsService.create(dto);
  }

  @Put(':id')
  @Roles('ADMIN')
  async update(@Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    return this.permissionsService.update(id, dto);
  }

  @Delete(':id')
  @Roles('ADMIN')
  async remove(@Param('id', ParseIntPipe) id: number) {
    await this.permissionsService.delete(id);
    return { success: true, message: 'Permission deleted successfully' };
  }
}