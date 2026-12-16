import { Controller, Post, Body, Get } from '@nestjs/common';
import { PaymentsService } from './payments.service';

@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('stk-push')
  async initiatePayment(@Body() body: { customerId: number, phoneNumber: string, amount: number }) {
    return this.paymentsService.initiateStkPush(body.customerId, body.phoneNumber, body.amount);
  }

  // This endpoint must be publicly accessible for Safaricom to reach it
  @Post('callback')
  async mpesaCallback(@Body() body: any) {
    return this.paymentsService.handleCallback(body);
  }

  @Get()
  async getAllPayments() {
    return this.paymentsService.findAll();
  }
}