import { Controller, Get, HttpCode, Header } from '@nestjs/common';
import { ApiTags. ApiOperation, ApiResponse } from '@nestjs/swagger';
import { AppService } from './app.service';

@ApiTags( 'system' )
@Controller()
export class AppController {
  constructor(private readonly appService: AppService ) {}

  @Get ()
  @ApiOperation({ summary: 'service identity' })
  @ApiResponse({ status: 200, description: 'Service is running '})
  getHello(): string {
    return this.appService.getHello();
  }

  @Get( 'health' )
  @HttpCode( 200 )
  @Header('cache-control', 'no store' )
  @ApiOperation({ summary: ' Health check(liveness + dependency summary)' })
  @ApiResponse({ status: 200, description: 'Health payload' })
  getHealth(): object{
    return this.appService.getHealth();
  }
  
}