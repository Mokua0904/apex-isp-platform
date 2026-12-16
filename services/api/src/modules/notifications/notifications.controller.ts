import { Controller, Get, Post, Body, Param, Query } from '@nestjs/common';
import { NotificationsService } from './notifications.service';

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  async getAll(@Query() query: any) {
    return this.notificationsService.findAll(query);
  }

  @Get('summary')
  async getSummary() {
    return this.notificationsService.getSummary();
  }

  @Get('customer/:customerId')
  async getCustomerNotifications(@Param('customerId') customerId: string) {
    return this.notificationsService.getCustomerNotifications(+customerId);
  }

  @Get(':id')
  async getOne(@Param('id') id: string) {
    return this.notificationsService.findOne(+id);
  }

  @Post('send')
  async send(@Body() dto: any) {
    return this.notificationsService.send(dto);
  }

  @Post('payment-confirmation')
  async paymentConfirmation(@Body() dto: any) {
    return this.notificationsService.sendPaymentConfirmation(dto);
  }

  @Post('expiry-reminder')
  async expiryReminder(@Body() dto: any) {
    return this.notificationsService.sendExpiryReminder(dto);
  }

  @Post('complaint-update')
  async complaintUpdate(@Body() dto: any) {
    return this.notificationsService.sendComplaintUpdate(dto);
  }

  @Post('ticket/:ticketId/notify')
  async notifyTicket(
    @Param('ticketId') ticketId: string,
    @Body() body: any,
  ) {
    return this.notificationsService.notifyTicketUpdate(+ticketId, body?.status, body?.note);
  }

  @Post('welcome')
  async welcome(@Body() dto: any) {
    return this.notificationsService.sendWelcome(dto);
  }

  @Post('suspension')
  async suspension(@Body() dto: any) {
    return this.notificationsService.sendSuspension(dto);
  }

  @Post('reactivation')
  async reactivation(@Body() dto: any) {
    return this.notificationsService.sendReactivation(dto);
  }

  @Post(':id/retry')
  async retry(@Param('id') id: string) {
    return this.notificationsService.retry(+id);
  }
}