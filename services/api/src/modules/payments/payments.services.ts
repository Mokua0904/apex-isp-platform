import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { Payment } from './entities/payment.entity';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    @InjectRepository(Payment)
    private paymentRepository: Repository<Payment>,
    private httpService: HttpService,
  ) {}

  // 1. Initiate STK Push (Customer clicks "Pay")
  async initiateStkPush(customerId: number, phoneNumber: string, amount: number) {
    const paymentNumber = `INV-${Date.now()}`;
    
    // Save initial pending payment
    const payment = this.paymentRepository.create({
      paymentNumber,
      customerId,
      amount,
      phoneNumber,
      status: 'PENDING',
    });
    await this.paymentRepository.save(payment);

    // TODO: Integrate actual Safaricom Daraja API call here
    // For now, we mock a successful API response to trigger the callback simulation
    const mockCheckoutRequestId = `ws_CO_${Date.now()}`;
    
    payment.checkoutRequestId = mockCheckoutRequestId;
    await this.paymentRepository.save(payment);

    return { 
      message: 'STK Push initiated. Check your phone.', 
      checkoutRequestId: mockCheckoutRequestId 
    };
  }

  // 2. Handle M-Pesa Callback (Safaricom sends the result here)
  async handleCallback(callbackData: any) {
    const { Body } = callbackData;
    if (!Body || !Body.stkCallback) {
      throw new BadRequestException('Invalid callback data');
    }

    const { CheckoutRequestID, ResultCode, ResultDesc, CallbackMetadata } = Body.stkCallback;

    // Find the pending payment
    const payment = await this.paymentRepository.findOne({ 
      where: { checkoutRequestId: CheckoutRequestID } 
    });

    if (!payment) {
      this.logger.error(`Payment not found for CheckoutRequestID: ${CheckoutRequestID}`);
      return;
    }

    // If already processed, ignore (Idempotency)
    if (payment.status !== 'PENDING') {
      this.logger.log(`Duplicate callback ignored for ${CheckoutRequestID}`);
      return;
    }

    if (ResultCode === 0) {
      // Payment Successful
      const metadata = CallbackMetadata.Item;
      const receiptNumber = metadata.find(item => item.Name === 'MpesaReceiptNumber')?.Value;

      // Check for Double Billing (Idempotency)
      const existingReceipt = await this.paymentRepository.findOne({ 
        where: { mpesaReceiptNumber: receiptNumber } 
      });

      if (existingReceipt) {
        this.logger.warn(`Double billing attempt blocked. Receipt: ${receiptNumber}`);
        return;
      }

      payment.status = 'SUCCESS';
      payment.mpesaReceiptNumber = receiptNumber;
      await this.paymentRepository.save(payment);

      // TODO: Trigger RADIUS reactivation here
      this.logger.log(`Payment successful for ${payment.customerId}. Receipt: ${receiptNumber}`);

    } else {
      // Payment Failed
      payment.status = 'FAILED';
      payment.failureReason = ResultDesc;
      await this.paymentRepository.save(payment);
      this.logger.log(`Payment failed for ${payment.customerId}: ${ResultDesc}`);
    }
  }

  async findAll() {
    return this.paymentRepository.find();
  }
}