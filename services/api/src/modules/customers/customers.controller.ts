import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { CustomersService } from './customers.service';
import { CustomerJwtGuard } from './customer-jwt.guard';

@Controller('customers')
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}

  // ==================== CUSTOMER PORTAL AUTH ====================

  @Post('auth/login')
  async customerLogin(@Body() body: any) {
    return this.customersService.login(body?.identifier, body?.password);
  }

  @Post('auth/forgot-password')
  async customerForgotPassword(@Body() body: any) {
    return this.customersService.forgotPassword(body?.identifier);
  }

  @Post('auth/reset-password')
  async customerResetPassword(@Body() body: any) {
    return this.customersService.resetPassword(body?.token, body?.newPassword);
  }

  @UseGuards(CustomerJwtGuard)
  @Get('auth/me')
  async customerMe(@Req() req: any) {
    return this.customersService.getSession(req.customer.id);
  }

  @UseGuards(CustomerJwtGuard)
  @Post('auth/change-password')
  async customerChangePassword(@Req() req: any, @Body() body: any) {
    return this.customersService.changePassword(
      req.customer.id,
      body?.currentPassword,
      body?.newPassword,
    );
  }

  @UseGuards(CustomerJwtGuard)
  @Put('me')
  async updateMe(@Req() req: any, @Body() body: any) {
    const customer = await this.customersService.updateMe(req.customer.id, body);
    return { success: true, customer };
  }

  // ==================== ADMIN CRUD ====================

  @Get()
  async getAllCustomers(@Query() query: any) {
    return this.customersService.findAll(query);
  }

  @Get(':id')
  async getCustomer(@Param('id') id: string) {
    return this.customersService.findOne(+id);
  }

  @Post()
  async createCustomer(@Body() customerData: any) {
    return this.customersService.create(customerData);
  }

  @Put(':id')
  async updateCustomer(@Param('id') id: string, @Body() updateData: any) {
    return this.customersService.update(+id, updateData);
  }

  @Delete(':id')
  async deleteCustomer(@Param('id') id: string) {
    return this.customersService.remove(+id);
  }

  @Put(':id/suspend')
  async suspendCustomer(
    @Param('id') id: string,
    @Body('reason') reason?: string,
  ) {
    return this.customersService.suspend(+id, reason);
  }

  @Put(':id/activate')
  async activateCustomer(@Param('id') id: string) {
    return this.customersService.activate(+id);
  }

  @Get(':id/usage')
  async getCustomerUsage(@Param('id') id: string) {
    return this.customersService.getUsageStats(+id);
  }
}