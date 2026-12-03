import {
  Controller, Get, Post, Patch, Delete, Param, Body, Query, UseGuards, ParseIntPipe,
} from '@nestjs/common';
import { ParseOptionalIntPipe } from '../../common/pipes/parse-optional-int.pipe';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { IsString, IsOptional } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { IotService } from './iot.service';
import { IotAllianceService } from './alliance/iot-alliance.service';
import { CreateIotDeviceDto, UpdateIotDeviceDto } from './dto/iot.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { STAFF_ROLES } from '../../common/auth/access-policy';
import { UserRole } from '@prisma/client';

class SendCommandDto {
  @ApiProperty()
  @IsString()
  command: string;

  @ApiProperty({ required: false })
  @IsOptional()
  payload?: any;
}

@ApiTags('IoT')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('iot')
export class IotController {
  constructor(
    private readonly iotService: IotService,
    private readonly alliance: IotAllianceService,
  ) {}

  // ── Alliance Laundry Digital (Speed Queen) ──
  @Get('alliance/machines')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.ADMIN_OUTLET, UserRole.TECHNICIAN)
  @ApiOperation({ summary: 'Daftar mesin di akun Alliance + tautannya ke mesin Di.Cuciin' })
  async allianceMachines() {
    return this.alliance.listRemoteMachines();
  }

  @Post('alliance/sync')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.ADMIN_OUTLET, UserRole.TECHNICIAN)
  @ApiOperation({ summary: 'Sinkronkan status mesin Alliance sekarang' })
  async allianceSync() {
    await this.alliance.pollOnce();
    return { synced: true };
  }

  @Post('devices')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.ADMIN_OUTLET, UserRole.TECHNICIAN)
  @ApiOperation({ summary: 'Register new IoT device' })
  async createDevice(@Body() createIotDeviceDto: CreateIotDeviceDto) {
    return this.iotService.createDevice(createIotDeviceDto);
  }

  @Get('devices')
  @Roles(...STAFF_ROLES)
  @ApiOperation({ summary: 'Get all IoT devices' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'outletId', required: false, type: String })
  async findAllDevices(
    @Query('page', new ParseOptionalIntPipe(1)) page?: number,
    @Query('limit', new ParseOptionalIntPipe(10)) limit?: number,
    @Query('outletId') outletId?: string,
  ) {
    return this.iotService.findAllDevices(page, limit, outletId);
  }

  @Get('devices/:id')
  @Roles(...STAFF_ROLES)
  @ApiOperation({ summary: 'Get IoT device by ID' })
  async findOneDevice(@Param('id') id: string) {
    return this.iotService.findOneDevice(id);
  }

  @Patch('devices/:id')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.ADMIN_OUTLET, UserRole.TECHNICIAN)
  @ApiOperation({ summary: 'Update IoT device' })
  async updateDevice(@Param('id') id: string, @Body() updateIotDeviceDto: UpdateIotDeviceDto) {
    return this.iotService.updateDevice(id, updateIotDeviceDto);
  }

  @Delete('devices/:id')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Delete IoT device' })
  async removeDevice(@Param('id') id: string) {
    return this.iotService.removeDevice(id);
  }

  // K10: heartbeat manual hanya teknisi/admin (perangkat memakai MQTT).
  @Post('devices/:id/heartbeat')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.ADMIN_OUTLET, UserRole.TECHNICIAN)
  @ApiOperation({ summary: 'Update device heartbeat' })
  async updateHeartbeat(@Param('id') id: string) {
    return this.iotService.updateHeartbeat(id);
  }

  // K10: perintah mesin (START/UNLOCK) tidak boleh dari customer.
  @Post('devices/:id/commands')
  @Roles(UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.ADMIN_OUTLET, UserRole.TECHNICIAN)
  @ApiOperation({ summary: 'Send command to device' })
  async sendCommand(@Param('id') id: string, @Body() sendCommandDto: SendCommandDto) {
    return this.iotService.sendCommand(id, sendCommandDto.command, sendCommandDto.payload);
  }

  @Get('devices/:id/events')
  @Roles(...STAFF_ROLES)
  @ApiOperation({ summary: 'Get device events' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  async getDeviceEvents(
    @Param('id') id: string,
    @Query('page', new ParseOptionalIntPipe(1)) page?: number,
    @Query('limit', new ParseOptionalIntPipe(10)) limit?: number,
  ) {
    return this.iotService.getDeviceEvents(id, page, limit);
  }
}
