import { Injectable, Logger } from "@nestjs/common";

/**
 * Klien REST Alliance Laundry Digital API (Speed Queen).
 * Dok: portal.alliancelaundrydigital.com/docs — auth header `X-Api-Key`,
 * batas 10 req/detik per key (429 bila lewat), 503 = lonjakan trafik sementara.
 *
 * Hanya transport: tidak menyentuh DB. Error dilempar sebagai `AllianceApiError`
 * (status HTTP + pesan) supaya pemanggil bisa membedakan "ditolak" vs "gangguan".
 */

export type AllianceMachineStatusId =
  | "AVAILABLE"
  | "COMPLETE"
  | "IN_USE"
  | "LUCKY_CYCLE"
  | "NETWORK_ERROR"
  | "OUT_OF_ORDER"
  | "PARTIAL_VEND"
  | "READY_TO_START"
  | "RESERVED"
  | "UNAVAILABLE"
  | "UNKNOWN";

export interface AllianceLocation {
  id: string;
  name: string;
  timezone?: string;
  address?: string;
}

export interface AllianceGateway {
  gatewayName: string;
  gatewayStatus: string; // "online" | "offline"
  latestStatusUpdate?: string;
}

export interface AllianceMachineState {
  statusId?: AllianceMachineStatusId;
  remainingSeconds?: number;
  remainingVend?: number;
  isDoorOpen?: boolean;
  receivedAt?: string;
  displayStatus?: string;
  selectedCycle?: { id: string; name: string };
}

export interface AllianceMachine {
  id: string;
  name: string;
  machineNumber?: string;
  networkNode?: string;
  modelNumber?: string;
  serialNumber?: string;
  machineType?: {
    name?: string;
    isWasher?: boolean;
    isDryer?: boolean;
    isCombo?: boolean;
  };
  location?: { id: string; name?: string };
  status?: AllianceMachineState;
}

export type AllianceCommandStatus = "QUEUED" | "COMPLETED" | "FAILED";

export type AllianceCommandRequest =
  | { command: "START"; params?: { forceRemoteStart?: boolean; remoteStartReason?: Record<string, unknown> } }
  | { command: "REMOTE_VEND"; params: { vendAmount: number } }
  | { command: "START_DRYER_WITH_TIME"; params: { minutes: number } }
  | { command: "STOP" }
  | { command: "CLEAR_ERROR" }
  | { command: "GET_PRICE" }
  | { command: "PROGRAM_OUT_OF_ORDER"; params: { enabled: boolean } };

export class AllianceApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "AllianceApiError";
  }

  /** Gangguan sementara (boleh dicoba lagi): jaringan, 429, 5xx. */
  get transient(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export function allianceConfig() {
  return {
    baseUrl: (process.env.ALD_API_BASE_URL || "https://api.alliancelaundrydigital.com").replace(/\/+$/, ""),
    apiKey: process.env.ALD_API_KEY || "",
    realtimeUrl:
      process.env.ALD_REALTIME_URL || "wss://realtime.alliancelaundrydigital.com/connection/websocket",
    timeoutMs: Number(process.env.ALD_TIMEOUT_MS ?? 10_000),
  };
}

/** Ambil array dari respons berhalaman `{ data: [...] }` atau array polos. */
function unwrapList<T>(body: unknown): T[] {
  if (Array.isArray(body)) return body as T[];
  const data = (body as { data?: unknown })?.data;
  return Array.isArray(data) ? (data as T[]) : [];
}

@Injectable()
export class AllianceClient {
  private readonly logger = new Logger(AllianceClient.name);

  get enabled(): boolean {
    return !!allianceConfig().apiKey;
  }

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown, auth: "x-api-key" | "authorization" = "x-api-key"): Promise<T> {
    const cfg = allianceConfig();
    if (!cfg.apiKey) throw new AllianceApiError(0, "ALD_API_KEY belum diset");
    const headers: Record<string, string> = { Accept: "application/json" };
    if (auth === "x-api-key") headers["X-Api-Key"] = cfg.apiKey;
    else headers["Authorization"] = cfg.apiKey;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    let res: Response;
    try {
      res = await fetch(cfg.baseUrl + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
    } catch (err) {
      throw new AllianceApiError(0, `Alliance API tidak terjangkau: ${(err as Error).message}`);
    }
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // biarkan sebagai teks
    }
    if (!res.ok) {
      const msg =
        (parsed as { message?: string })?.message ??
        (typeof parsed === "string" && parsed ? parsed.slice(0, 200) : `HTTP ${res.status}`);
      throw new AllianceApiError(res.status, `Alliance API ${method} ${path.split("?")[0]} → ${res.status}: ${msg}`, parsed);
    }
    return parsed as T;
  }

  async listLocations(): Promise<AllianceLocation[]> {
    return unwrapList<AllianceLocation>(await this.request("GET", "/v1/locations?pageSize=50"));
  }

  async listGateways(locationId: string): Promise<AllianceGateway[]> {
    return unwrapList<AllianceGateway>(await this.request("GET", `/v1/locations/${enc(locationId)}/gateways`));
  }

  async listMachines(locationId: string): Promise<AllianceMachine[]> {
    return unwrapList<AllianceMachine>(await this.request("GET", `/v1/locations/${enc(locationId)}/machines?pageSize=50`));
  }

  async getMachine(locationId: string, machineId: string): Promise<AllianceMachine> {
    return this.request("GET", `/v1/locations/${enc(locationId)}/machines/${enc(machineId)}`);
  }

  /** Kirim perintah ke mesin. Mengembalikan id perintah Alliance (untuk cek status). */
  async sendCommand(locationId: string, machineId: string, cmd: AllianceCommandRequest): Promise<string> {
    const res = await this.request<{ id?: string }>(
      "POST",
      `/v1/locations/${enc(locationId)}/machines/${enc(machineId)}/commands`,
      cmd,
    );
    if (!res?.id) throw new AllianceApiError(502, "Alliance API tidak mengembalikan id perintah", res);
    return String(res.id);
  }

  async getCommandStatus(locationId: string, machineId: string, commandId: string): Promise<AllianceCommandStatus> {
    const res = await this.request<{ status?: AllianceCommandStatus }>(
      "GET",
      `/v1/locations/${enc(locationId)}/machines/${enc(machineId)}/commands/${enc(commandId)}`,
    );
    return (res?.status ?? "QUEUED") as AllianceCommandStatus;
  }

  /** JWT untuk websocket realtime (header Authorization berisi API key, sesuai dok). */
  async realtimeToken(): Promise<string> {
    const res = await this.request<{ token?: string }>("POST", "/v1/realtime/auth", undefined, "authorization");
    if (!res?.token) throw new AllianceApiError(502, "Alliance realtime auth tanpa token", res);
    return res.token;
  }
}

const enc = (s: string) => encodeURIComponent(s);
