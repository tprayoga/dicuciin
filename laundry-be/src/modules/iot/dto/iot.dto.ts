import { IsString, IsOptional, IsEnum, IsNumber, IsUUID, IsIn, Matches, Max, Min, ValidateIf } from 'class-validator';

/**
 * IOT = status dari perangkat (MQTT); MANUAL = belum terintegrasi, kondisi diatur admin;
 * ALLIANCE = mesin Speed Queen via Alliance Laundry Digital API.
 */
export const CONTROL_MODES = ['IOT', 'MANUAL', 'ALLIANCE'] as const;
const CONTROL_MODE_MSG = 'controlMode harus IOT, MANUAL, atau ALLIANCE';
export const DEVICE_STATUSES = ['ONLINE', 'OFFLINE', 'MAINTENANCE'] as const;
import { ApiProperty } from '@nestjs/swagger';
import { DeviceType } from '@prisma/client';

export class CreateIotDeviceDto {
  @ApiProperty()
  @IsString()
  outletId: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  kioskId?: string;

  @ApiProperty()
  @IsString()
  deviceCode: string;

  @ApiProperty({ enum: DeviceType })
  @IsEnum(DeviceType)
  deviceType: DeviceType;

  @ApiProperty()
  @IsString()
  name: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  manufacturer?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  model?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  firmwareVersion?: string;

  /** Batch 6 (S3): kapasitas mesin dalam kg. */
  @ApiProperty({ required: false, example: 10 })
  @IsNumber()
  @Min(1)
  @Max(100)
  @IsOptional()
  capacityKg?: number | null;

  /** Batch 6 (S3): layanan yang dijalankan mesin (harga & durasi per outlet). null = lepas. */
  @ApiProperty({ required: false, nullable: true })
  @IsUUID()
  @IsOptional()
  serviceId?: string | null;

  /** IOT (default) atau MANUAL (tanpa IoT: scan QR langsung menandai mesin dipakai). */
  @ApiProperty({ required: false, enum: CONTROL_MODES, example: 'MANUAL' })
  @IsIn(CONTROL_MODES as unknown as string[], { message: CONTROL_MODE_MSG })
  @IsOptional()
  controlMode?: (typeof CONTROL_MODES)[number];

  /** ALLIANCE: id mesin Alliance (mac_xxx). null = lepas tautan. */
  @ApiProperty({ required: false, nullable: true, example: 'mac_48fd12' })
  @ValidateIf((_o, v) => v !== null)
  @Matches(/^mac_[A-Za-z0-9]+$/, { message: 'ID mesin Alliance tidak valid (contoh: mac_48fd12)' })
  @IsOptional()
  externalMachineId?: string | null;

  /** ALLIANCE: id lokasi Alliance (loc_xxx). */
  @ApiProperty({ required: false, nullable: true, example: 'loc_aa761b' })
  @ValidateIf((_o, v) => v !== null)
  @Matches(/^loc_[A-Za-z0-9]+$/, { message: 'ID lokasi Alliance tidak valid (contoh: loc_aa761b)' })
  @IsOptional()
  externalLocationId?: string | null;

  @ApiProperty({ required: false, enum: DEVICE_STATUSES })
  @IsIn(DEVICE_STATUSES as unknown as string[], { message: 'status harus ONLINE, OFFLINE, atau MAINTENANCE' })
  @IsOptional()
  status?: string;
}

export class UpdateIotDeviceDto {
  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  name?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  firmwareVersion?: string;

  /** Kondisi mesin. Mode MANUAL: ONLINE = Tersedia, MAINTENANCE = tidak bisa dipesan. */
  @ApiProperty({ required: false, enum: DEVICE_STATUSES })
  @IsIn(DEVICE_STATUSES as unknown as string[], { message: 'status harus ONLINE, OFFLINE, atau MAINTENANCE' })
  @IsOptional()
  status?: string;

  /** IOT (default) atau MANUAL (tanpa IoT: scan QR langsung menandai mesin dipakai). */
  @ApiProperty({ required: false, enum: CONTROL_MODES, example: 'MANUAL' })
  @IsIn(CONTROL_MODES as unknown as string[], { message: CONTROL_MODE_MSG })
  @IsOptional()
  controlMode?: (typeof CONTROL_MODES)[number];

  /** ALLIANCE: id mesin Alliance (mac_xxx). null = lepas tautan. */
  @ApiProperty({ required: false, nullable: true, example: 'mac_48fd12' })
  @ValidateIf((_o, v) => v !== null)
  @Matches(/^mac_[A-Za-z0-9]+$/, { message: 'ID mesin Alliance tidak valid (contoh: mac_48fd12)' })
  @IsOptional()
  externalMachineId?: string | null;

  /** ALLIANCE: id lokasi Alliance (loc_xxx). */
  @ApiProperty({ required: false, nullable: true, example: 'loc_aa761b' })
  @ValidateIf((_o, v) => v !== null)
  @Matches(/^loc_[A-Za-z0-9]+$/, { message: 'ID lokasi Alliance tidak valid (contoh: loc_aa761b)' })
  @IsOptional()
  externalLocationId?: string | null;

  /** Batch 6 (S3): kapasitas mesin dalam kg. */
  @ApiProperty({ required: false, example: 10 })
  @IsNumber()
  @Min(1)
  @Max(100)
  @IsOptional()
  capacityKg?: number | null;

  /** Batch 6 (S3): layanan yang dijalankan mesin (harga & durasi per outlet). null = lepas. */
  @ApiProperty({ required: false, nullable: true })
  @IsUUID()
  @IsOptional()
  serviceId?: string | null;
}
