import { Module } from '@nestjs/common';
import { IotController } from './iot.controller';
import { IotService } from './iot.service';
import { IotMqttService } from './iot-mqtt.service';
import { IotMachineService } from './iot-machine.service';
import { AllianceClient } from './alliance/alliance-client';
import { IotAllianceService } from './alliance/iot-alliance.service';

@Module({
  controllers: [IotController],
  providers: [IotService, IotMqttService, IotMachineService, AllianceClient, IotAllianceService],
  exports: [IotService, IotMachineService, IotAllianceService],
})
export class IotModule {}
