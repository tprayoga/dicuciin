import type { AllianceMachineStatusId } from "./alliance-client";

/**
 * Terjemahan status Alliance → model Di.Cuciin (fungsi murni, mudah diuji).
 *
 * Dua hal berbeda:
 * 1. `deviceStatusFor` — status fisik IotDevice.status (ketersediaan di aplikasi):
 *    ONLINE | IN_USE | MAINTENANCE | ERROR | OFFLINE (dibaca effectiveMachineStatus).
 * 2. `lifecycleEventFor` — event untuk perintah START aktif (dipakai handleDeviceEvent):
 *    ACK | STARTED | COMPLETED | null.
 */

/** Status fisik mesin. `null` = tidak diketahui → biarkan status lama. */
export function deviceStatusFor(
  status: AllianceMachineStatusId | string | undefined | null,
  gatewayOnline = true,
): string | null {
  if (!gatewayOnline) return "OFFLINE";
  switch ((status ?? "").toUpperCase()) {
    case "AVAILABLE":
    case "COMPLETE": // siklus selesai, pintu belum dibuka — siap dipakai berikutnya
      return "ONLINE";
    case "IN_USE":
    case "LUCKY_CYCLE":
    case "READY_TO_START": // sudah dibayar, menunggu tombol Start
    case "PARTIAL_VEND": // sedang diisi koin oleh orang di lokasi
      return "IN_USE";
    case "OUT_OF_ORDER": // diset pemilik di Alliance
    case "RESERVED": // dicadangkan untuk wash/dry/fold
      return "MAINTENANCE";
    case "UNAVAILABLE": // mesin dalam kondisi error
      return "ERROR";
    case "NETWORK_ERROR": // gateway hidup tapi mesin terputus
      return "OFFLINE";
    default:
      return null;
  }
}

/**
 * Event lifecycle dari status mesin, relatif terhadap status perintah START aktif
 * (`commandStatus`). Hati-hati agar siklus koin orang lain tidak "menyelesaikan"
 * perintah kita: COMPLETED hanya bila perintah sudah RUNNING.
 */
export function lifecycleEventFor(
  status: AllianceMachineStatusId | string | undefined | null,
  commandStatus: string | null | undefined,
): "ACK" | "STARTED" | "COMPLETED" | null {
  if (!commandStatus) return null;
  const s = (status ?? "").toUpperCase();
  const running = commandStatus === "RUNNING";
  const waiting = commandStatus === "PUBLISHED" || commandStatus === "ACKED" || commandStatus === "TIMEOUT";
  if ((s === "IN_USE" || s === "LUCKY_CYCLE") && (waiting || running)) return running ? null : "STARTED";
  if (s === "READY_TO_START" && commandStatus === "PUBLISHED") return "ACK";
  if ((s === "COMPLETE" || s === "AVAILABLE") && running) return "COMPLETED";
  return null;
}

/** Event mesin websocket (`machine.event`) → event lifecycle. */
export function lifecycleEventForMachineEvent(
  type: string | undefined | null,
  commandStatus: string | null | undefined,
): "STARTED" | "COMPLETED" | null {
  if (!commandStatus) return null;
  const t = (type ?? "").toLowerCase();
  if (t === "cycle_start" && commandStatus !== "RUNNING") return "STARTED";
  if (t === "cycle_end" && commandStatus === "RUNNING") return "COMPLETED";
  return null;
}

/** Perintah START boleh dikirim hanya bila mesin siap (dok: AVAILABLE/PARTIAL_VEND). */
export function canRemoteStart(status: AllianceMachineStatusId | string | undefined | null): boolean {
  const s = (status ?? "").toUpperCase();
  return s === "AVAILABLE" || s === "PARTIAL_VEND";
}

/** Pesan ramah untuk pelanggan saat mesin tidak bisa dinyalakan. */
export function notStartableReason(status: string | undefined | null, gatewayOnline: boolean): string {
  if (!gatewayOnline) return "Mesin sedang tidak terhubung ke jaringan. Hubungi petugas outlet.";
  switch ((status ?? "").toUpperCase()) {
    case "IN_USE":
    case "LUCKY_CYCLE":
    case "READY_TO_START":
      return "Mesin sedang dipakai. Coba lagi setelah siklus selesai atau hubungi petugas outlet.";
    case "COMPLETE":
      return "Siklus sebelumnya selesai tapi pintu belum dibuka. Buka & tutup pintu mesin lalu coba lagi.";
    case "OUT_OF_ORDER":
    case "RESERVED":
      return "Mesin sedang tidak melayani. Hubungi petugas outlet.";
    case "NETWORK_ERROR":
      return "Mesin terputus dari jaringan. Hubungi petugas outlet.";
    default:
      return "Mesin sedang bermasalah. Hubungi petugas outlet.";
  }
}

export type AllianceStartMode = "REMOTE_VEND" | "START";

export function allianceStartMode(): AllianceStartMode {
  return (process.env.ALD_START_MODE ?? "REMOTE_VEND").toUpperCase() === "START" ? "START" : "REMOTE_VEND";
}
