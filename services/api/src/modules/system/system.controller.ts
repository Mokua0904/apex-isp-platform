import { Controller, Get, Post, Put, Body, Param, Query } from '@nestjs/common';
import { SystemService } from './system.service';

@Controller('system')
export class SystemController {
  constructor(private readonly systemService: SystemService) {}

  // Zones
  @Get('zones')
  async getZones(@Query('includeInactive') includeInactive?: string) {
    return this.systemService.getZones(includeInactive === 'true');
  }

  @Get('zones/:id')
  async getZone(@Param('id') id: string) {
    return this.systemService.getZone(+id);
  }

  @Post('zones')
  async createZone(@Body() dto: any) {
    return this.systemService.createZone(dto, dto.actorId);
  }

  @Put('zones/:id/rename')
  async renameZone(@Param('id') id: string, @Body() body: any) {
    return this.systemService.renameZone(+id, body.name, body.actorId, body.reason);
  }

  @Put('zones/:id/deactivate')
  async deactivateZone(@Param('id') id: string, @Body() body: any) {
    return this.systemService.deactivateZone(+id, body.actorId, body.reason);
  }

  // Settings
  @Get('settings')
  async getSettings() {
    return this.systemService.getSettings();
  }

  @Put('settings')
  async updateSettings(@Body() dto: any) {
    return this.systemService.updateSettings(dto);
  }
}