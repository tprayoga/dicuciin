/** Mesin Speed Queen via Alliance Laundry Digital API — Alliance dipalsukan, PostgreSQL nyata. */
import { Test } from "@nestjs/testing";
import { BookingStatus, OrderStatus, PaymentStatus } from "@prisma/client";
import { PrismaService } from "../../src/common/prisma/prisma.service";
import { OrdersService } from "../../src/modules/orders/orders.service";
import { BookingsService } from "../../src/modules/bookings/bookings.service";
import { IotService } from "../../src/modules/iot/iot.service";
import { PaymentsService } from "../../src/modules/payments/payments.service";
import { PAYMENT_GATEWAY } from "../../src/modules/payments/gateway/payment-gateway.interface";
import {
  IotMachineService,
  START_MACHINE,
} from "../../src/modules/iot/iot-machine.service";
import { IotMqttService } from "../../src/modules/iot/iot-mqtt.service";
import { AllianceApiError, AllianceClient } from "../../src/modules/iot/alliance/alliance-client";
import { IotAllianceService } from "../../src/modules/iot/alliance/iot-alliance.service";
import { WalletLedgerService } from "../../src/modules/wallets/wallet-ledger.service";
import { PromosService } from "../../src/modules/promos/promos.service";
import { PointService } from "../../src/modules/points/point.service";
import { MembershipTierService } from "../../src/modules/memberships/membership-tier.service";
import { B2BPartnerService } from "../../src/modules/partners/b2b-partner.service";
import { CampaignService } from "../../src/modules/campaigns/campaign.service";
import { LoyaltyConfigService } from "../../src/modules/loyalty-config/loyalty-config.service";
import { WalletTopupService } from "../../src/modules/payments/wallet-topup.service";
import { BookingMaintenanceService } from "../../src/modules/operations/booking-maintenance.service";
import {
  controllableGateway,
  createCustomer,
  createMachine,
  createOutlet,
  createServiceWithPrice,
  inMinutes,
  resetDb,
} from "./helpers";

describe("Mesin Speed Queen via Alliance — PostgreSQL nyata", () => {
  let prisma: PrismaService;
  let orders: OrdersService;
  let payments: PaymentsService;
  let bookings: BookingsService;
  let iot: IotMachineService;
  let jobs: BookingMaintenanceService;
  const gw = controllableGateway();
  const mqtt = { publishCommand: jest.fn(), eventHandler: undefined as any };
  let alliance: IotAllianceService;
  let iotAdmin: IotService;
  // Alliance palsu: status mesin & gateway bisa diatur per test.
  const ald = {
    machineStatus: "AVAILABLE",
    remainingVend: 20000,
    gateway: "online",
    commandStatus: "QUEUED",
    sendError: null as Error | null,
  };
  let sent = 0;
  const fakeClient = {
    enabled: true,
    getMachine: jest.fn(async (_loc: string, id: string): Promise<any> => {
      if (id === "mac_missing") throw new AllianceApiError(404, "Machine not found");
      return {
        id,
        name: "Machine Node - 250",
        ...(id === "mac_washer_only" ? { machineType: { name: "Washer Extractor 30 lbs.", isWasher: true, isDryer: false } } : {}),
        status: { statusId: ald.machineStatus, remainingVend: ald.remainingVend },
      };
    }),
    listMachines: jest.fn(async () => [
      { id: "mac_test1", name: "Machine Node - 250", status: { statusId: ald.machineStatus, remainingVend: ald.remainingVend } },
    ]),
    listGateways: jest.fn(async () => [{ gatewayName: "gw", gatewayStatus: ald.gateway }]),
    listLocations: jest.fn(async () => [{ id: "loc_test", name: "Outlet Uji" }]),
    sendCommand: jest.fn(async (): Promise<string> => {
      if (ald.sendError) throw ald.sendError;
      sent += 1;
      return `cmd_${sent}`;
    }),
    getCommandStatus: jest.fn(async () => ald.commandStatus),
    realtimeToken: jest.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        PrismaService,
        OrdersService,
        BookingsService,
        IotService,
        PaymentsService,
        IotMachineService,
        WalletLedgerService,
        BookingMaintenanceService,
        // Batch 4: sapuan top-up diuji di wallet-topup.int-spec.
        { provide: WalletTopupService, useValue: { syncPending: jest.fn() } },
        { provide: IotMqttService, useValue: mqtt },
        { provide: AllianceClient, useValue: fakeClient },
        IotAllianceService,
        { provide: PAYMENT_GATEWAY, useValue: gw },
        {
          provide: PromosService,
          useValue: { evaluatePromo: jest.fn(), commitUsage: jest.fn() },
        },
        { provide: PointService, useValue: { earn: jest.fn() } },
        {
          provide: MembershipTierService,
          useValue: {
            ensureStatus: jest.fn(async () => ({ currentTier: null })),
            getBenefits: jest.fn(async () => ({
              pointMultiplier: 1,
              cashbackRate: 0,
            })),
            recordSuccessfulTransaction: jest.fn(),
          },
        },
        {
          provide: B2BPartnerService,
          useValue: { recordSuccessfulTransaction: jest.fn() },
        },
        {
          provide: CampaignService,
          useValue: { qualifyReferralOnFirstTransaction: jest.fn() },
        },
        { provide: LoyaltyConfigService, useValue: { pointEarnRate: 1000 } },
      ],
    }).compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    orders = moduleRef.get(OrdersService);
    payments = moduleRef.get(PaymentsService);
    bookings = moduleRef.get(BookingsService);
    iot = moduleRef.get(IotMachineService);
    jobs = moduleRef.get(BookingMaintenanceService);
    alliance = moduleRef.get(IotAllianceService);
    iotAdmin = moduleRef.get(IotService);
  });
  afterAll(() => prisma.$disconnect());

  let outlet: any, service: any;
  beforeEach(async () => {
    await resetDb(prisma);
    gw.charges.clear();
    gw.cancelCharge.mockClear();
    mqtt.publishCommand.mockClear();
    Object.assign(ald, { machineStatus: "AVAILABLE", remainingVend: 20000, gateway: "online", commandStatus: "QUEUED", sendError: null });
    Object.values(fakeClient).forEach((f: any) => f?.mockClear?.());
    sent = 0;
    outlet = await createOutlet(prisma);
    service = await createServiceWithPrice(prisma, outlet.id, 10000);
  });

  const order = async (c: any, machineId: string) =>
    (await orders.create(
      {
        customerId: c.customer.id,
        outletId: outlet.id,
        sourcePlatform: "MOBILE_APP",
        items: [{ serviceId: service.id, quantity: 1 }],
        deviceId: machineId,
      } as any,
      c.user.id,
    )) as any;
  const expireBooking = (orderId: string, minutes = -5) =>
    prisma.machineBooking.update({
      where: { orderId },
      data: { expiresAt: inMinutes(minutes) },
    });
  const workers = <T>(n: number, fn: () => Promise<T>) =>
    Promise.all(Array.from({ length: n }, fn));
  const paidOrder = async (c: any, machineId: string) => {
    const o = await order(c, machineId);
    await payments.payOrderWithWallet(c.user.id, o.id);
    return o;
  };

  const speedQueen = async (mac = "mac_test1") =>
    prisma.iotDevice.create({
      data: {
        outletId: outlet.id,
        deviceCode: `SQ-${Math.random().toString(36).slice(2, 8)}`,
        deviceType: "WASHING_MACHINE",
        name: "Speed Queen 250",
        status: "ONLINE",
        controlMode: "ALLIANCE",
        externalMachineId: mac,
        externalLocationId: "loc_test",
      },
    });
  const cmdOf = (orderId: string) =>
    prisma.iotCommand.findFirstOrThrow({ where: { orderId }, orderBy: { createdAt: "desc" } });
  const bookingOf = (orderId: string) => prisma.machineBooking.findUniqueOrThrow({ where: { orderId } });
  const statusInList = async (id: string) =>
    ((await bookings.listOutletMachines(outlet.id)) as any).machines.find((m: any) => (m.deviceId ?? m.id) === id)?.status;

  it("scan QR → REMOTE_VEND sebesar harga mesin dikirim ke Alliance (bukan MQTT), pesan minta tekan START", async () => {
    const sq = await speedQueen();
    const c = await createCustomer(prisma, { balance: 50000 });
    const o = await paidOrder(c, sq.id);
    const res: any = await bookings.verifyByDeviceCode(c.user.id, sq.deviceCode);
    expect(res.message).toMatch(/tekan tombol START di Speed Queen 250/);
    expect(mqtt.publishCommand).not.toHaveBeenCalled();
    expect(fakeClient.sendCommand).toHaveBeenCalledTimes(1);
    expect(fakeClient.sendCommand).toHaveBeenCalledWith("loc_test", "mac_test1", {
      command: "REMOTE_VEND",
      params: { vendAmount: 20000 },
    });
    const cmd = await cmdOf(o.id);
    expect(cmd.status).toBe("PUBLISHED");
    expect((cmd.payload as any).alliance).toMatchObject({ commandId: "cmd_1", commandStatus: "QUEUED", vendAmount: 20000 });
  });

  it("siklus penuh: perintah dikonfirmasi gateway → ACKED; mesin IN_USE → booking IN_USE; COMPLETE → order selesai & mesin tersedia", async () => {
    const sq = await speedQueen();
    const c = await createCustomer(prisma, { balance: 50000 });
    const o = await paidOrder(c, sq.id);
    await bookings.verifyByDeviceCode(c.user.id, sq.deviceCode);

    ald.commandStatus = "COMPLETED";
    ald.machineStatus = "READY_TO_START";
    await alliance.pollOnce();
    expect((await cmdOf(o.id)).status).toBe("ACKED");

    ald.machineStatus = "IN_USE";
    await alliance.pollOnce();
    expect((await cmdOf(o.id)).status).toBe("RUNNING");
    expect((await bookingOf(o.id)).status).toBe(BookingStatus.IN_USE);
    expect((await prisma.iotDevice.findUniqueOrThrow({ where: { id: sq.id } })).status).toBe("IN_USE");

    ald.machineStatus = "COMPLETE";
    await alliance.pollOnce();
    expect((await cmdOf(o.id)).status).toBe("COMPLETED");
    expect((await bookingOf(o.id)).status).toBe(BookingStatus.DONE);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe(OrderStatus.COMPLETED);
    expect(await statusInList(sq.id)).toBe("AVAILABLE");
  });

  it("mesin sedang dipakai orang lain saat scan → ditolak dengan alasan, tanpa vend; scan ulang setelah tersedia → vend", async () => {
    const sq = await speedQueen();
    const c = await createCustomer(prisma, { balance: 50000 });
    const o = await paidOrder(c, sq.id);
    ald.machineStatus = "IN_USE";
    await expect(bookings.verifyByDeviceCode(c.user.id, sq.deviceCode)).rejects.toThrow("Mesin sedang dipakai");
    expect(fakeClient.sendCommand).not.toHaveBeenCalled();
    expect((await cmdOf(o.id)).status).toBe("FAILED");

    ald.machineStatus = "AVAILABLE";
    const res: any = await bookings.verifyByDeviceCode(c.user.id, sq.deviceCode);
    expect(res.activation.status).toBe("PUBLISHED");
    expect(fakeClient.sendCommand).toHaveBeenCalledTimes(1);
  });

  it("gateway offline → scan ditolak 'tidak terhubung'; polling menandai mesin OFFLINE sehingga tidak bisa dipesan", async () => {
    const sq = await speedQueen();
    const c = await createCustomer(prisma, { balance: 50000 });
    await paidOrder(c, sq.id);
    ald.gateway = "offline";
    await expect(bookings.verifyByDeviceCode(c.user.id, sq.deviceCode)).rejects.toThrow("tidak terhubung");
    expect(fakeClient.sendCommand).not.toHaveBeenCalled();

    const sq2 = await speedQueen("mac_test2");
    await alliance.pollOnce();
    expect((await prisma.iotDevice.findUniqueOrThrow({ where: { id: sq2.id } })).status).toBe("OFFLINE");
    expect(await statusInList(sq2.id)).toBe("OFFLINE");
    const c2 = await createCustomer(prisma, { balance: 50000 });
    await expect(order(c2, sq2.id)).rejects.toThrow("Mesin sedang tidak tersedia");
  });

  it("anti vend ganda: START TIMEOUT padahal vend sudah masuk (READY_TO_START) → scan ulang tidak vend lagi", async () => {
    const sq = await speedQueen();
    const c = await createCustomer(prisma, { balance: 50000 });
    const o = await paidOrder(c, sq.id);
    await bookings.verifyByDeviceCode(c.user.id, sq.deviceCode);
    expect(fakeClient.sendCommand).toHaveBeenCalledTimes(1);
    // Pelanggan belum menekan START > batas ACK → pemulihan mencap TIMEOUT.
    await prisma.iotCommand.updateMany({ where: { orderId: o.id }, data: { sentAt: inMinutes(-30) } });
    await jobs.recoverStuck();
    expect((await cmdOf(o.id)).status).toBe("TIMEOUT");

    ald.machineStatus = "READY_TO_START";
    await bookings.verifyByDeviceCode(c.user.id, sq.deviceCode);
    expect(fakeClient.sendCommand).toHaveBeenCalledTimes(1);
    expect((await cmdOf(o.id)).status).toBe("ACKED");

    ald.machineStatus = "IN_USE";
    await alliance.pollOnce();
    expect((await bookingOf(o.id)).status).toBe(BookingStatus.IN_USE);
  });

  it("Alliance API sibuk (503) → perintah FAILED dengan pesan ramah, bisa dicoba lagi", async () => {
    const sq = await speedQueen();
    const c = await createCustomer(prisma, { balance: 50000 });
    const o = await paidOrder(c, sq.id);
    ald.sendError = new AllianceApiError(503, "Alliance API POST → 503");
    await expect(bookings.verifyByDeviceCode(c.user.id, sq.deviceCode)).rejects.toThrow("Server mesin sedang sibuk");
    expect((await cmdOf(o.id)).status).toBe("FAILED");
    ald.sendError = null;
    await expect(bookings.verifyByDeviceCode(c.user.id, sq.deviceCode)).resolves.toBeTruthy();
    expect((await cmdOf(o.id)).status).toBe("PUBLISHED");
  });

  it("gateway gagal menjalankan perintah (status FAILED dari Alliance) → START FAILED", async () => {
    const sq = await speedQueen();
    const c = await createCustomer(prisma, { balance: 50000 });
    const o = await paidOrder(c, sq.id);
    await bookings.verifyByDeviceCode(c.user.id, sq.deviceCode);
    ald.commandStatus = "FAILED";
    await alliance.pollOnce();
    expect((await cmdOf(o.id)).status).toBe("FAILED");
  });

  it("siklus koin pelanggan walk-in: mesin tampil sedang dipakai, tapi tidak menyelesaikan order siapa pun; mesin error tidak bisa dipesan", async () => {
    const sq = await speedQueen();
    ald.machineStatus = "IN_USE";
    await alliance.pollOnce();
    expect(await statusInList(sq.id)).toBe("IN_USE");
    ald.machineStatus = "UNAVAILABLE";
    await alliance.pollOnce();
    expect(await statusInList(sq.id)).toBe("OFFLINE");
    const c = await createCustomer(prisma, { balance: 50000 });
    await expect(order(c, sq.id)).rejects.toThrow("Mesin sedang tidak tersedia");
    ald.machineStatus = "COMPLETE";
    await alliance.pollOnce();
    expect(await statusInList(sq.id)).toBe("AVAILABLE");
    expect(await prisma.iotCommand.count()).toBe(0);
  });

  it("realtime: machine.status IN_USE lalu machine.event cycle_end → booking berjalan lalu selesai", async () => {
    const sq = await speedQueen();
    const c = await createCustomer(prisma, { balance: 50000 });
    const o = await paidOrder(c, sq.id);
    await bookings.verifyByDeviceCode(c.user.id, sq.deviceCode);
    await alliance.handleRealtime("machine.status:location:loc_test", {
      status: "IN_USE",
      machine: { id: "mac_test1" },
      location: { id: "loc_test" },
    });
    expect((await cmdOf(o.id)).status).toBe("RUNNING");
    await alliance.handleRealtime("machine.event:location:loc_test", { type: "cycle_end", machine: { id: "mac_test1" } });
    expect((await cmdOf(o.id)).status).toBe("COMPLETED");
    expect((await bookingOf(o.id)).status).toBe(BookingStatus.DONE);
    // Mesin yang tidak ditautkan diabaikan.
    await expect(
      alliance.handleRealtime("machine.status:location:loc_test", { status: "IN_USE", machine: { id: "mac_unknown" } }),
    ).resolves.toBeUndefined();
  });

  it("mesin error saat siklus berjalan → siklus terputus: FAILED, booking EXPIRED, rekonsiliasi MACHINE_FAULT; reset mesin tidak menyelesaikan order", async () => {
    const sq = await speedQueen();
    const c = await createCustomer(prisma, { balance: 50000 });
    const o = await paidOrder(c, sq.id);
    await bookings.verifyByDeviceCode(c.user.id, sq.deviceCode);
    ald.machineStatus = "IN_USE";
    await alliance.pollOnce();
    expect((await cmdOf(o.id)).status).toBe("RUNNING");

    ald.machineStatus = "UNAVAILABLE";
    await alliance.pollOnce();
    expect((await cmdOf(o.id)).status).toBe("FAILED");
    expect((await bookingOf(o.id)).status).toBe(BookingStatus.EXPIRED);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe(OrderStatus.PAID);
    const rec = await prisma.paymentReconciliation.findFirstOrThrow({ where: { orderId: o.id } });
    expect(rec.reason).toBe("MACHINE_FAULT");
    expect(rec.status).toBe("OPEN");
    // Poll berulang (masih error) → tetap satu rekonsiliasi.
    await alliance.pollOnce();
    expect(await prisma.paymentReconciliation.count({ where: { orderId: o.id } })).toBe(1);

    ald.machineStatus = "AVAILABLE";
    await alliance.pollOnce();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe(OrderStatus.PAID);
    expect(await statusInList(sq.id)).toBe("AVAILABLE");
  });

  it("realtime machine.error saat siklus berjalan juga memutus siklus", async () => {
    const sq = await speedQueen();
    const c = await createCustomer(prisma, { balance: 50000 });
    const o = await paidOrder(c, sq.id);
    await bookings.verifyByDeviceCode(c.user.id, sq.deviceCode);
    await alliance.handleRealtime("machine.status:location:loc_test", { status: "IN_USE", machine: { id: "mac_test1" } });
    await alliance.handleRealtime("machine.error:location:loc_test", { name: "ERROR_DOOR_LOCK", code: 21, machine: { id: "mac_test1" } });
    expect((await cmdOf(o.id)).status).toBe("FAILED");
    expect(await prisma.paymentReconciliation.count({ where: { orderId: o.id, reason: "MACHINE_FAULT" } })).toBe(1);
  });

  it("admin: tautan diverifikasi ke Alliance (mesin harus ada & tipe cocok)", async () => {
    const base = { outletId: outlet.id, name: "SQ", controlMode: "ALLIANCE", externalLocationId: "loc_test" } as any;
    await expect(
      iotAdmin.createDevice({ ...base, deviceType: "WASHING_MACHINE", deviceCode: "SQ-M1", externalMachineId: "mac_missing" }),
    ).rejects.toThrow("tidak ditemukan");
    await expect(
      iotAdmin.createDevice({ ...base, deviceType: "DRYER_MACHINE", deviceCode: "SQ-M2", externalMachineId: "mac_washer_only" }),
    ).rejects.toThrow("tidak cocok");
    await expect(
      iotAdmin.createDevice({ ...base, deviceType: "WASHING_MACHINE", deviceCode: "SQ-M3", externalMachineId: "mac_washer_only" }),
    ).resolves.toBeTruthy();
  });

  it("admin: mode Alliance wajib bertaut, satu mesin Alliance tidak boleh ditautkan dua kali", async () => {
    const base = { outletId: outlet.id, deviceType: "WASHING_MACHINE", name: "SQ Baru" } as any;
    await expect(
      iotAdmin.createDevice({ ...base, deviceCode: "SQ-A", controlMode: "ALLIANCE" }),
    ).rejects.toThrow("wajib memilih mesin Alliance");
    await iotAdmin.createDevice({
      ...base,
      deviceCode: "SQ-B",
      controlMode: "ALLIANCE",
      externalMachineId: "mac_dup",
      externalLocationId: "loc_test",
    });
    await expect(
      iotAdmin.createDevice({
        ...base,
        deviceCode: "SQ-C",
        controlMode: "ALLIANCE",
        externalMachineId: "mac_dup",
        externalLocationId: "loc_test",
      }),
    ).rejects.toThrow("sudah ditautkan");
    const m = await createMachine(prisma, outlet.id);
    await expect(iotAdmin.updateDevice(m.id, { controlMode: "ALLIANCE" } as any)).rejects.toThrow("wajib memilih");
  });
});
