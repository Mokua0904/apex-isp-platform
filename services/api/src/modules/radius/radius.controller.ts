import { Controller, Post, Body, Get } from '@nestjs/common';
import { RadiusService } from './radius.services';

@Controller('radius')
export class RadiusController {
    constructor(private readonly radiusService: RadiusService) {}

    @Post('activate')
    async activate(@Body('username') username: string) {
        return this.radiusService.activateUser(username);
    }
    
    @Post('suspend')
    async suspend(@Body('username') username: string) {
        return this.radiusService.suspendUser(username);
    }

    @Get('health')
    async health() {
        return this.radiusService.checkRouterHealth();
    }
}