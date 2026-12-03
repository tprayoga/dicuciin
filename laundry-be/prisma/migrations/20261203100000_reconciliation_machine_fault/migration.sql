-- Mesin (Alliance) melapor error saat siklus pelanggan berjalan → ditinjau admin. Aditif.
ALTER TYPE "ReconciliationReason" ADD VALUE IF NOT EXISTS 'MACHINE_FAULT';
