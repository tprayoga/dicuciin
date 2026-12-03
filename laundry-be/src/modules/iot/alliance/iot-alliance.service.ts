import { BadGatewayException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { BookingStatus, OrderStatus, Prisma, ReconciliationReason } from "@prisma/client";
import WebSocket = require("ws");
import { PrismaService } from "../../../common/prisma/prisma.service";
import type { DeviceEventHandler } from "../iot-mqtt.service";
import { recordReconciliationInTx } from "../../payments/reconciliation-record";
import {
  AllianceApiError,
  AllianceClient,
  AllianceCommandRequest,
  AllianceMachine,
  allianceConfig,
} from "./alliance-client";
import {
  allianceStartMode,
  canRemoteStart,
  deviceStatusFor,
  lifecycleEventFor,
  lifecycleEventForMachineEvent,
  notStartableReason,
} from "./alliance-mapping";

export const ALLIANCE_MODE = "ALLIANCE";

/** Status perintah START yang masih "hidup" (sama dengan ACTIVE_STATUSES + TIMEOUT untuk event terlambat). */
const TRACKED_COMMAND_STATUSES = ["PUBLISHED", "ACKED", "RUNNING", "TIMEOUT"];

/** Status mesin yang berarti siklus pelanggan terputus (mesin error). */
const FAULT_STATUSES = ["UNAVAILABLE"];

/** Jejak Alliance di IotCommand.payload.alliance (payload tidak ditimpa event). */
interface AlliancePayload {
  attemptedAt?: string;
  commandId?: string;
  command?: string;
  vendAmount?: number;
  statusBefore?: string;
  commandStatus?: string;
}

/**
 * Integrasi mesin Speed Queen lewat Alliance Laundry Digital API.
 *
 * Alur (memakai lifecycle START yang sudah ada di IotMachineService):
 * 1. `markPublished` (klaim atomik PENDING→PUBLISHED) memanggil `dispatchStart`:
 *    cek gateway & status mesin → kirim REMOTE_VEND (default) / START → simpan id
 *    perintah Alliance di payload. Gagal → command FAILED dengan alasan ramah.
 * 2. Polling (fallback) + websocket realtime menerjemahkan status mesin menjadi
 *    event ACK/STARTED/COMPLETED → `handleDeviceEvent` (booking IN_USE/DONE),
 *    sekaligus memperbarui status fisik mesin (ONLINE/IN_USE/OFFLINE/ERROR…).
 *
 * Hanya instance pm2 #0 yang menjalankan polling & websocket (cluster 2 instance).
 * Nonaktif bila ALD_API_KEY kosong, NODE_ENV=test, atau ALD_SYNC_ENABLED=false.
 */
@Injectable()
export class IotAllianceService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(IotAllianceService.name);

  /** Di-set IotMachineService.onModuleInit (hindari circular DI). */
  eventHandler?: DeviceEventHandler;

  private pollTimer?: NodeJS.Timeout;
  private polling = false;
  private ws?: WebSocket;
  private wsChannels = new Set<string>();
  private wsReconnectTimer?: NodeJS.Timeout;
  private wsAttempts = 0;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: AllianceClient,
  ) {}

  // ───────────────────────── lifecycle modul ─────────────────────────

  private get syncEnabled(): boolean {
    if (!this.client.enabled) return false;
    if (process.env.NODE_ENV === "test") return false;
    if (process.env.ALD_SYNC_ENABLED === "false") return false;
    const instance = process.env.NODE_APP_INSTANCE ?? process.env.pm_id_instance;
    return instance === undefined || instance === "0";
  }

  onModuleInit() {
    if (!this.client.enabled) {
      this.logger.log("ALD_API_KEY tidak diset — integrasi Alliance nonaktif.");
      return;
    }
    if (!this.syncEnabled) return;
    const every = Math.max(10, Number(process.env.ALD_POLL_SECONDS ?? 30)) * 1000;
    this.pollTimer = setInterval(() => void this.pollOnce(), every);
    setTimeout(() => void this.pollOnce(), 5_000);
    if (process.env.ALD_REALTIME_ENABLED !== "false") {
      setTimeout(() => void this.connectRealtime(), 3_000);
    }
    this.logger.log(`Sinkronisasi Alliance aktif (polling ${every / 1000} dtk).`);
  }

  onModuleDestroy() {
    this.stopped = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.wsReconnectTimer) clearTimeout(this.wsReconnectTimer);
    this.ws?.close();
  }

  // ───────────────────────── kirim START ─────────────────────────

  /**
   * Kirim START ke mesin Alliance untuk command yang BARU diklaim PUBLISHED.
   * Tidak pernah melempar: kegagalan dicatat sebagai command FAILED (+ alasan)
   * sehingga alur retry `requestMachineStart` tetap berlaku.
   */
  async dispatchStart(commandId: string) {
    const command = await this.prisma.iotCommand.findUnique({
      where: { id: commandId },
      include: { device: true },
    });
    if (!command || command.status !== "PUBLISHED") return command;
    const { device } = command;
    const loc = device.externalLocationId;
    const mac = device.externalMachineId;
    if (!loc || !mac) {
      return this.failCommand(command.id, "Mesin belum ditautkan ke Alliance. Hubungi petugas outlet.", {});
    }

    let machine: AllianceMachine;
    let gatewayOnline = true;
    try {
      const [m, gateways] = await Promise.all([
        this.client.getMachine(loc, mac),
        this.client.listGateways(loc),
      ]);
      machine = m;
      gatewayOnline = gateways.length === 0 || gateways.some((g) => g.gatewayStatus?.toLowerCase() === "online");
    } catch (err) {
      this.logger.error(`Gagal membaca mesin Alliance ${mac}: ${(err as Error).message}`);
      return this.failCommand(command.id, "Server mesin sedang tidak bisa dihubungi. Coba lagi sebentar lagi.", {
        cause: (err as Error).message,
      });
    }
    const statusBefore = machine.status?.statusId ?? "UNKNOWN";
    await this.applyDeviceStatus(device.id, deviceStatusFor(statusBefore, gatewayOnline));

    // Percobaan ulang setelah vend sebelumnya MASUK (mesin menunggu tombol Start):
    // jangan vend lagi (anti kredit ganda) — lanjutkan sebagai ACK.
    if (gatewayOnline && statusBefore === "READY_TO_START" && command.orderId) {
      const recent = await this.prisma.iotCommand.findMany({
        where: {
          orderId: command.orderId,
          id: { not: command.id },
          createdAt: { gte: new Date(Date.now() - 30 * 60_000) },
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, payload: true },
      });
      const earlier = recent.find(
        (c) => !!((c.payload as Record<string, any>)?.alliance as AlliancePayload | undefined)?.attemptedAt,
      );
      if (earlier) {
        await this.mergePayload(command.id, { statusBefore, commandStatus: "REUSED", attemptedAt: new Date().toISOString() });
        await this.emit(device.deviceCode, "ACK", command.id, { source: "alliance", reused: earlier.id, statusBefore });
        return this.prisma.iotCommand.findUnique({ where: { id: command.id } });
      }
    }

    if (!gatewayOnline || !canRemoteStart(statusBefore)) {
      return this.failCommand(command.id, notStartableReason(statusBefore, gatewayOnline), {
        statusBefore,
        gatewayOnline,
      });
    }

    const vend = machine.status?.remainingVend ?? 0;
    const request: AllianceCommandRequest =
      allianceStartMode() === "REMOTE_VEND" && vend > 0
        ? { command: "REMOTE_VEND", params: { vendAmount: vend } }
        : { command: "START", params: { forceRemoteStart: false, remoteStartReason: { orderId: command.orderId } } };

    // Tandai percobaan SEBELUM kirim: bila respons hilang (timeout) tapi vend masuk,
    // percobaan berikutnya tahu dan tidak vend ulang.
    await this.mergePayload(command.id, {
      attemptedAt: new Date().toISOString(),
      command: request.command,
      vendAmount: request.command === "REMOTE_VEND" ? vend : undefined,
      statusBefore,
    });
    try {
      const aldId = await this.client.sendCommand(loc, mac, request);
      await this.mergePayload(command.id, { commandId: aldId, commandStatus: "QUEUED" });
      this.logger.log(`START order ${command.orderId} → Alliance ${request.command} ${mac} (perintah ${aldId})`);
    } catch (err) {
      const e = err as AllianceApiError;
      this.logger.error(`Kirim perintah Alliance ${mac} gagal: ${e.message}`);
      return this.failCommand(
        command.id,
        e.transient
          ? "Server mesin sedang sibuk. Coba lagi sebentar lagi."
          : "Mesin menolak perintah. Hubungi petugas outlet.",
        { cause: e.message, httpStatus: e.status },
      );
    }
    return this.prisma.iotCommand.findUnique({ where: { id: command.id } });
  }

  private async failCommand(commandId: string, reason: string, detail: Record<string, unknown>) {
    await this.prisma.iotCommand.updateMany({
      where: { id: commandId, status: "PUBLISHED" },
      data: {
        status: "FAILED",
        response: { source: "alliance", ...detail, error: reason } as Prisma.InputJsonValue,
      },
    });
    return this.prisma.iotCommand.findUnique({ where: { id: commandId } });
  }

  private async mergePayload(commandId: string, patch: AlliancePayload) {
    const cmd = await this.prisma.iotCommand.findUnique({ where: { id: commandId }, select: { payload: true } });
    const base = (cmd?.payload as Record<string, unknown>) ?? {};
    const prev = (base.alliance as AlliancePayload) ?? {};
    const next = JSON.parse(JSON.stringify({ ...prev, ...patch }));
    await this.prisma.iotCommand.update({
      where: { id: commandId },
      data: { payload: { ...base, alliance: next } as Prisma.InputJsonValue },
    });
  }

  private async emit(deviceCode: string, eventType: string, commandId: string | undefined, payload: Record<string, unknown>) {
    if (!this.eventHandler) return;
    try {
      await this.eventHandler({ deviceCode, eventType, commandId, payload: { source: "alliance", ...payload } });
    } catch (err) {
      this.logger.error(`Gagal memproses event Alliance ${eventType}: ${(err as Error).message}`);
    }
  }

  private async applyDeviceStatus(deviceId: string, status: string | null) {
    if (!status) return;
    await this.prisma.iotDevice.updateMany({
      where: { id: deviceId },
      data: { status, lastHeartbeatAt: new Date() },
    });
  }

  // ───────────────────────── sinkronisasi status ─────────────────────────

  /** Satu putaran polling: status mesin per lokasi + status perintah Alliance. */
  async pollOnce() {
    if (this.polling) return;
    this.polling = true;
    try {
      const devices = await this.prisma.iotDevice.findMany({
        where: { controlMode: ALLIANCE_MODE, externalMachineId: { not: null }, externalLocationId: { not: null } },
        select: { id: true, deviceCode: true, externalMachineId: true, externalLocationId: true },
      });
      const locations = [...new Set(devices.map((d) => d.externalLocationId!))];
      this.ensureRealtime(locations);
      for (const loc of locations) {
        try {
          const [machines, gateways] = await Promise.all([this.client.listMachines(loc), this.client.listGateways(loc)]);
          const gatewayOnline = gateways.length === 0 || gateways.some((g) => g.gatewayStatus?.toLowerCase() === "online");
          const byId = new Map(machines.map((m) => [m.id, m]));
          for (const d of devices.filter((x) => x.externalLocationId === loc)) {
            const m = byId.get(d.externalMachineId!);
            await this.applyMachineStatus(d, m?.status?.statusId ?? (m ? "UNKNOWN" : "NETWORK_ERROR"), gatewayOnline, {
              remainingSeconds: m?.status?.remainingSeconds,
              via: "poll",
            });
          }
        } catch (err) {
          this.logger.warn(`Polling lokasi Alliance ${loc} gagal: ${(err as Error).message}`);
        }
      }
      await this.pollCommands();
    } catch (err) {
      this.logger.error(`Polling Alliance gagal: ${(err as Error).message}`);
    } finally {
      this.polling = false;
    }
  }

  /** Perintah yang sudah terkirim tapi belum dikonfirmasi gateway → cek ke Alliance. */
  async pollCommands() {
    const commands = await this.prisma.iotCommand.findMany({
      where: {
        status: { in: ["PUBLISHED", "ACKED"] },
        device: { controlMode: ALLIANCE_MODE },
        payload: { path: ["alliance", "commandStatus"], equals: "QUEUED" },
      },
      include: { device: true },
      take: 50,
    });
    for (const c of commands) {
      const ald = ((c.payload as Record<string, unknown>)?.alliance ?? {}) as AlliancePayload;
      if (!ald.commandId || !c.device.externalLocationId || !c.device.externalMachineId) continue;
      try {
        const st = await this.client.getCommandStatus(c.device.externalLocationId, c.device.externalMachineId, ald.commandId);
        if (st === "QUEUED") continue;
        await this.mergePayload(c.id, { commandStatus: st });
        if (st === "COMPLETED") {
          await this.emit(c.device.deviceCode, "ACK", c.id, { allianceCommandId: ald.commandId });
        } else if (st === "FAILED") {
          await this.emit(c.device.deviceCode, "FAILED", c.id, {
            allianceCommandId: ald.commandId,
            error: "Gateway Alliance gagal menjalankan perintah",
          });
        }
      } catch (err) {
        this.logger.warn(`Cek status perintah Alliance ${ald.commandId} gagal: ${(err as Error).message}`);
      }
    }
  }

  /**
   * Terapkan status mesin (dari polling / websocket): status fisik + event
   * lifecycle untuk perintah START aktif terbaru mesin ini.
   */
  async applyMachineStatus(
    device: { id: string; deviceCode: string },
    statusId: string,
    gatewayOnline: boolean,
    extra: Record<string, unknown> = {},
  ) {
    await this.applyDeviceStatus(device.id, deviceStatusFor(statusId, gatewayOnline));
    if (!gatewayOnline) return;
    const active = await this.latestTrackedCommand(device.id);
    if (active?.status === "RUNNING" && FAULT_STATUSES.includes(statusId.toUpperCase())) {
      await this.interruptCycle(active.id, device, statusId, extra);
      return;
    }
    const event = lifecycleEventFor(statusId, active?.status);
    if (event && active) {
      await this.emit(device.deviceCode, event, active.id, { machineStatus: statusId, ...extra });
    }
  }

  /**
   * Mesin error saat siklus pelanggan berjalan: cucian terputus. Jangan biarkan
   * order otomatis "selesai" ketika teknisi mereset mesin (AVAILABLE) — perintah
   * dicap FAILED, booking diakhiri (EXPIRED, mesin tidak terkunci), dan dibuat
   * rekonsiliasi MACHINE_FAULT untuk keputusan admin (jadwal ulang / refund).
   * Idempoten: hanya perintah yang masih RUNNING yang diproses (sekali).
   */
  async interruptCycle(
    commandId: string,
    device: { id: string; deviceCode: string },
    statusId: string,
    extra: Record<string, unknown> = {},
  ) {
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.iotCommand.updateMany({
        where: { id: commandId, status: "RUNNING" },
        data: {
          status: "FAILED",
          executedAt: now,
          response: {
            source: "alliance",
            error: "Mesin error saat siklus berjalan — cucian pelanggan terputus",
            machineStatus: statusId,
            ...extra,
          } as Prisma.InputJsonValue,
        },
      });
      if (claimed.count !== 1) return null;
      const command = await tx.iotCommand.findUniqueOrThrow({ where: { id: commandId } });
      await tx.iotEvent.create({
        data: {
          deviceId: device.id,
          eventType: "CYCLE_INTERRUPTED",
          payload: { source: "alliance", machineStatus: statusId, commandId, orderId: command.orderId } as Prisma.InputJsonValue,
        },
      });
      if (!command.orderId) return { commandId, orderId: null };
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${command.orderId} FOR UPDATE`;
      await tx.machineBooking.updateMany({
        where: { orderId: command.orderId, status: { in: [BookingStatus.RESERVED, BookingStatus.IN_USE] } },
        data: { status: BookingStatus.EXPIRED, endedAt: now },
      });
      const order = await tx.order.findUnique({ where: { id: command.orderId } });
      const payment = order?.paidPaymentId
        ? await tx.payment.findUnique({ where: { id: order.paidPaymentId } })
        : null;
      if (order && payment && order.status === OrderStatus.PAID) {
        await recordReconciliationInTx(tx, {
          payment,
          order,
          reason: ReconciliationReason.MACHINE_FAULT,
          note: `Mesin ${device.deviceCode} melapor error (${statusId}) saat siklus berjalan — cucian pelanggan terputus. Periksa mesin, lalu jadwalkan ulang atau refund.`,
        });
      }
      await tx.auditLog.create({
        data: {
          action: "OPS_MACHINE_FAULT",
          entity: "IotCommand",
          entityId: commandId,
          changes: { orderId: command.orderId, deviceId: device.id, machineStatus: statusId } as Prisma.InputJsonValue,
        },
      });
      return { commandId, orderId: command.orderId };
    });
    if (result) {
      this.logger.warn(
        `Mesin ${device.deviceCode} error saat siklus order ${result.orderId ?? "-"} — dibuat rekonsiliasi MACHINE_FAULT`,
      );
    }
    return result;
  }

  private latestTrackedCommand(deviceId: string) {
    return this.prisma.iotCommand.findFirst({
      where: {
        deviceId,
        command: "START_MACHINE",
        status: { in: TRACKED_COMMAND_STATUSES },
        createdAt: { gte: new Date(Date.now() - 6 * 3600_000) },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true },
    });
  }

  // ───────────────────────── websocket realtime ─────────────────────────

  /**
   * Klien protokol Centrifuge (JSON) minimal: connect(token) → subscribe channel
   * status/event/error per lokasi → terapkan publikasi. Reconnect dengan backoff
   * (token baru tiap koneksi). Polling tetap jalan sebagai jaring pengaman.
   */
  async connectRealtime() {
    if (this.stopped) return;
    try {
      const devices = await this.prisma.iotDevice.findMany({
        where: { controlMode: ALLIANCE_MODE, externalLocationId: { not: null } },
        select: { externalLocationId: true },
        distinct: ["externalLocationId"],
      });
      const locations = devices.map((d) => d.externalLocationId!);
      if (!locations.length) {
        this.scheduleReconnect(5 * 60_000); // belum ada mesin Alliance — cek lagi nanti
        return;
      }
      const token = await this.client.realtimeToken();
      this.wsChannels = new Set(
        locations.flatMap((loc) => [
          `machine.status:location:${loc}`,
          `machine.event:location:${loc}`,
          `machine.error:location:${loc}`,
        ]),
      );
      const ws = new WebSocket(allianceConfig().realtimeUrl);
      this.ws = ws;
      let nextId = 1;
      ws.on("open", () => ws.send(JSON.stringify({ id: nextId++, connect: { token, name: "dicuciin-be" } })));
      ws.on("message", (raw) => {
        for (const line of raw.toString().split("\n")) {
          if (!line.trim()) continue;
          let msg: Record<string, any>;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (Object.keys(msg).length === 0) {
            ws.send("{}"); // ping server → pong
            continue;
          }
          if (msg.connect) {
            this.wsAttempts = 0;
            this.logger.log(`Realtime Alliance terhubung (${this.wsChannels.size} channel).`);
            for (const channel of this.wsChannels) ws.send(JSON.stringify({ id: nextId++, subscribe: { channel } }));
            continue;
          }
          if (msg.error) {
            this.logger.warn(`Realtime Alliance error: ${JSON.stringify(msg.error)}`);
            continue;
          }
          const push = msg.push ?? msg;
          const channel: string | undefined = push.channel;
          const data = push.pub?.data;
          if (channel && data) void this.handleRealtime(channel, data);
        }
      });
      ws.on("close", (code) => {
        if (this.ws === ws) this.ws = undefined;
        if (!this.stopped) {
          this.logger.warn(`Realtime Alliance terputus (${code}); sambung ulang.`);
          this.scheduleReconnect();
        }
      });
      ws.on("error", (err) => this.logger.warn(`Realtime Alliance: ${err.message}`));
    } catch (err) {
      this.logger.warn(`Gagal membuka realtime Alliance: ${(err as Error).message}`);
      this.scheduleReconnect();
    }
  }

  /**
   * Mesin/lokasi Alliance baru ditautkan setelah server menyala → sambungkan
   * (ulang) websocket sekarang, jangan menunggu jadwal cek ulang 5 menit.
   * Hanya di instance yang menjalankan sinkronisasi.
   */
  private ensureRealtime(locations: string[]) {
    if (!this.syncEnabled || this.stopped || process.env.ALD_REALTIME_ENABLED === "false") return;
    if (!locations.length) return;
    const missing = locations.some((l) => !this.wsChannels.has(`machine.status:location:${l}`));
    const state = this.ws?.readyState;
    if (state === WebSocket.CONNECTING) return;
    if (!missing && state === WebSocket.OPEN) return;
    if (!missing && this.wsReconnectTimer && this.wsAttempts > 0) return; // backoff gangguan jaringan berjalan
    if (this.wsReconnectTimer) {
      clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = undefined;
    }
    const old = this.ws;
    this.ws = undefined;
    if (old) {
      old.removeAllListeners();
      old.on("error", () => undefined);
      old.close();
    }
    this.logger.log(`Realtime Alliance: menyambung untuk ${locations.length} lokasi.`);
    void this.connectRealtime();
  }

  private scheduleReconnect(delayMs?: number) {
    if (this.stopped || this.wsReconnectTimer) return;
    this.wsAttempts++;
    const delay = delayMs ?? Math.min(5 * 60_000, 5_000 * 2 ** Math.min(this.wsAttempts, 6));
    this.wsReconnectTimer = setTimeout(() => {
      this.wsReconnectTimer = undefined;
      void this.connectRealtime();
    }, delay);
  }

  /** Publikasi realtime → status/lifecycle. Mesin yang tidak ditautkan diabaikan. */
  async handleRealtime(channel: string, data: Record<string, any>) {
    const machineId: string | undefined = data?.machine?.id ?? data?.machineId;
    if (!machineId) return;
    const device = await this.prisma.iotDevice.findFirst({
      where: { externalMachineId: machineId, controlMode: ALLIANCE_MODE },
      select: { id: true, deviceCode: true },
    });
    if (!device) return;

    if (channel.startsWith("machine.status")) {
      const statusId = data.status ?? data.statusId;
      if (statusId) {
        await this.applyMachineStatus(device, String(statusId), true, {
          remainingSeconds: data.remainingSeconds,
          via: "realtime",
        });
      }
    } else if (channel.startsWith("machine.event")) {
      const type = data.type ?? data.eventType ?? data.event ?? data.name;
      const active = await this.latestTrackedCommand(device.id);
      const event = lifecycleEventForMachineEvent(type, active?.status);
      if (event && active) {
        await this.emit(device.deviceCode, event, active.id, { machineEvent: type, via: "realtime" });
      }
    } else if (channel.startsWith("machine.error")) {
      this.logger.warn(`Mesin Alliance ${machineId} error: ${data.name ?? ""} (${data.code ?? "-"})`);
      await this.prisma.iotEvent.create({
        data: { deviceId: device.id, eventType: "ERROR", payload: { source: "alliance", ...data } as Prisma.InputJsonValue },
      });
      // Error mesin = UNAVAILABLE (tidak menunggu kabar status terpisah).
      await this.applyMachineStatus(device, "UNAVAILABLE", true, { error: data.name, code: data.code, via: "realtime" });
    }
  }

  // ───────────────────────── admin ─────────────────────────

  /** Daftar mesin di akun Alliance + tautannya ke mesin Di.Cuciin (untuk admin). */
  async listRemoteMachines() {
    if (!this.client.enabled) {
      return { enabled: false, locations: [] as unknown[] };
    }
    try {
      return await this.fetchRemoteMachines();
    } catch (err) {
      this.logger.error(`Daftar mesin Alliance gagal: ${(err as Error).message}`);
      throw new BadGatewayException("Server Alliance sedang tidak bisa dihubungi. Coba lagi sebentar lagi.");
    }
  }

  private async fetchRemoteMachines() {
    const linked = await this.prisma.iotDevice.findMany({
      where: { externalMachineId: { not: null } },
      select: { id: true, name: true, deviceCode: true, externalMachineId: true, outlet: { select: { name: true } } },
    });
    const byMac = new Map(linked.map((d) => [d.externalMachineId!, d]));
    const locations = await this.client.listLocations();
    const out = [];
    for (const loc of locations) {
      const [machines, gateways] = await Promise.all([this.client.listMachines(loc.id), this.client.listGateways(loc.id)]);
      const gatewayOnline = gateways.length === 0 || gateways.some((g) => g.gatewayStatus?.toLowerCase() === "online");
      out.push({
        id: loc.id,
        name: loc.name,
        address: loc.address,
        gatewayOnline,
        gateways: gateways.map((g) => ({ name: g.gatewayName, status: g.gatewayStatus, lastUpdate: g.latestStatusUpdate })),
        machines: machines.map((m) => ({
          id: m.id,
          name: m.name,
          machineNumber: m.machineNumber,
          model: m.modelNumber?.trim(),
          type: m.machineType?.isDryer ? "DRYER" : m.machineType?.isWasher ? "WASHER" : "OTHER",
          typeName: m.machineType?.name,
          status: m.status?.statusId ?? "UNKNOWN",
          lastReportedAt: m.status?.receivedAt ?? null,
          linkedDevice: byMac.get(m.id) ?? null,
        })),
      });
    }
    return { enabled: true, locations: out };
  }
}
