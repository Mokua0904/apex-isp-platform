import { Controller, Get, Post, Put, Body, Param, Query, Res } from '@nestjs/common';
import { NocService } from './noc.service';

@Controller('noc')
export class NocController {
  constructor(private readonly nocService: NocService) {}

  @Get('overview')
  async getOverview() {
    return this.nocService.getOverview();
  }

  @Post('network/refresh')
  async refreshNetwork() {
    return this.nocService.refreshNetworkStatus();
  }

  // --- Connection Status (#10) ---
  @Get('customers/:customerId/connection-status')
  async getCustomerConnectionStatus(@Param('customerId') customerId: string) {
    return this.nocService.getConnectionStatus({ customerId: +customerId });
  }

  @Get('connection-status')
  async getConnectionStatus(@Query('username') username?: string, @Query('customerId') customerId?: string) {
    return this.nocService.getConnectionStatus({
      customerId: customerId ? Number(customerId) : undefined,
      username,
    });
  }

  // --- NAT/SNAT Sources (#15) ---
  @Get('sources')
  async listSources() {
    return this.nocService.listSources();
  }

  @Post('sources')
  async createSource(@Body() dto: any) {
    return this.nocService.createSource(dto);
  }

  @Put('sources/:id')
  async updateSource(@Param('id') id: string, @Body() dto: any) {
    return this.nocService.updateSource(+id, dto);
  }

  // --- NAT/SNAT Ingestion & Search (#15) ---
  @Post('nat-logs/ingest')
  async ingestNatLogs(@Body() dto: any) {
    return this.nocService.ingest(dto);
  }

  @Get('nat-logs')
  async searchNatLogs(@Query() query: any) {
    return this.nocService.searchNatLogs(query);
  }

  // Authorised export endpoint — protect with Admin/NOC role guard when auth is wired
  @Get('nat-logs/export')
  async exportNatLogs(
    @Query() query: any,
    @Res({ passthrough: true }) res: any,
  ) {
    const format = query.format || 'csv';
    const result = await this.nocService.exportNatLogs(query, format);
    res.setHeader('Content-Type', result.mimeType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${result.filename}"`,
    );
    return result.content;
  }

  @Post('nat-logs/purge')
  async purgeExpiredLogs() {
    return this.nocService.purgeExpiredLogs();
  }
}