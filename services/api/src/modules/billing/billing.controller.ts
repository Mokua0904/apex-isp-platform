import { Controller, Get, Post, Body, Param, Query } from '@nestjs/common';
import { BillingService } from './billing.service';


@Controller('billing')
export class BillingController {
    constructor (private readonly billingService: BillilngService) {}

    @Get('invoices')
    async getInvoices(@Query() query: any)
    {
        return this.billingService.findAll(query);
    }

    @Get('summary')
    async getSummary() {
        return this.billingService.getSummary();
    }

    @Get('invoices/:id')
    async getInvoice(@Param('id') id: string) {
        return this.billingService.findOne(+id);
    }

    @Post('invoices')
    async createInvoice(@Body() dto: any)
    {
        return this.billingService.createInvoice(dto);
    }

    @Post('invoices/:id/offline-payment')
    async recordofflinepayment(@Param('id') id: string, @Body() dto: any) {
        return this.billingService.recordofflinepayment(+id, dto);
    }

    @Post('invoices/:id/correct')
    async correctInvoice(@Param('id') id: string, @Body() body: any) {
        return this.billingService.correctInvoice(
            +id,
            body.actorId,
            body.reason,
            body.newStatus,
        );
    }

    @Post('run-overdue-check')
    async runOverdueCheck() {
        return this.billingService.processOverdueInvoices();
    }

}