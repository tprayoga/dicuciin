-- Mesin Alliance Laundry Digital (Speed Queen): tautan ke id mesin/lokasi eksternal.
ALTER TABLE "iot_devices" ADD COLUMN "externalMachineId" TEXT;
ALTER TABLE "iot_devices" ADD COLUMN "externalLocationId" TEXT;
CREATE UNIQUE INDEX "iot_devices_externalMachineId_key" ON "iot_devices"("externalMachineId");
