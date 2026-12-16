import { Controller, Get, Post, Put, Body } from '@nestjs/common';
import { SettingsService } from './settings.service';

@Controller('settings')
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  // --- SMS ---
  @Get('sms')
  async getSMSSettings() {
    return this.settingsService.getSMSSettings();
  }

  @Put('sms/twilio')
  async updateTwilioSettings(@Body() twilioConfig: any) {
    return this.settingsService.updateTwilioSettings(twilioConfig);
  }

  @Put('sms/http')
  async updateHttpSmsSettings(@Body() httpSmsConfig: any) {
    return this.settingsService.updateHttpSmsSettings(httpSmsConfig);
  }

  @Put('sms/africastalking')
  async updateAfricasTalkingSettings(@Body() config: any) {
    return this.settingsService.updateAfricasTalkingSettings(config);
  }

  @Put('sms/templates')
  async updateSmsTemplates(@Body() config: any) {
    return this.settingsService.updateSmsTemplates(config);
  }

  @Post('sms/test')
  async testSmsConfiguration(@Body() testData: any) {
    return this.settingsService.testSmsConfiguration(testData);
  }

  // --- Email ---
  @Get('email')
  async getEmailSettings() {
    return this.settingsService.getEmailSettings();
  }

  @Put('email')
  async updateEmailSettings(@Body() emailConfig: any) {
    return this.settingsService.updateEmailSettings(emailConfig);
  }

  // --- Company ---
  @Get('company')
  async getCompanySettings() {
    return this.settingsService.getCompanySettings();
  }

  @Put('company')
  async updateCompanySettings(@Body() companyConfig: any) {
    return this.settingsService.updateCompanySettings(companyConfig);
  }

  // --- RADIUS ---
  @Get('radius')
  async getRadiusSettings() {
    return this.settingsService.getRadiusSettings();
  }

  @Put('radius')
  async updateRadiusSettings(@Body() radiusConfig: any) {
    return this.settingsService.updateRadiusSettings(radiusConfig);
  }

  @Post('radius/restart')
  async restartRadiusServer(@Body() body: any) {
    return this.settingsService.restartRadiusServer(body?.actorId);
  }

  // --- System ---
  @Get('system')
  async getSystemSettings() {
    return this.settingsService.getSystemSettings();
  }

  @Put('system')
  async updateSystemSettings(@Body() systemConfig: any) {
    return this.settingsService.updateSystemSettings(systemConfig);
  }
}