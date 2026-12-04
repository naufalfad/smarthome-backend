import { prisma } from '../../services/db.service.js';
import {
  IDeviceProvider,
  DeviceProviderState,
  StandardizedDeviceCommand,
  DeviceCommandResult,
  ProviderStatus,
  ProviderHealthCheck,
} from '../device-provider.types.js';
import { ConnectionTestResult } from './home-assistant.provider.js';

export interface HttpWebhookProviderConfig {
  controlMode?: 'DIRECT' | 'POWER_PROXY';
  turnOnUrl?: string;
  turnOffUrl?: string;
  statusUrl?: string;
  method?: 'GET' | 'POST' | 'PUT';
  headers?: Record<string, string>;
  turnOnBody?: Record<string, any> | string;
  turnOffBody?: Record<string, any> | string;
  statusPath?: string;
  onValue?: string;
}

/**
 * HTTP / REST WEBHOOK PROVIDER
 * Universal driver for Shelly, Tasmota HTTP, Tuya Webhooks, IFTTT, or custom ESP32 HTTP endpoints.
 * Supports Smart Plug POWER_PROXY mode for legacy appliances.
 */
export class HttpWebhookProvider implements IDeviceProvider {
  public readonly providerType = 'HTTP_WEBHOOK';
  public readonly name = 'HTTP / REST Webhook (Shelly / Tasmota / Custom)';
  public readonly isHardware = true;

  private isInitialized = false;
  private isRunning = false;
  private startedAt: Date | null = null;
  private activeErrors = 0;
  private lastError: string | null = null;
  private syncInterval: ReturnType<typeof setInterval> | null = null;

  public async initialize(): Promise<void> {
    this.isInitialized = true;
  }

  public async start(): Promise<void> {
    if (!this.isInitialized) await this.initialize();
    this.isRunning = true;
    this.startedAt = new Date();
    if (!this.syncInterval) {
      this.syncInterval = setInterval(() => {
        this.syncManagedDevices().catch(() => {});
      }, 5000);
    }
  }

  public async stop(): Promise<void> {
    this.isRunning = false;
    if (this.syncInterval) {
      clearInterval(this.syncInterval);
      this.syncInterval = null;
    }
  }

  private async syncManagedDevices(): Promise<void> {
    const devs = await prisma.device.findMany({
      where: { providerType: this.providerType },
      select: { id: true },
    });
    if (devs.length === 0) return;
    await Promise.allSettled(devs.map((d) => this.getDeviceState(d.id)));
  }

  private async fetchWithTimeout(
    url: string,
    options: RequestInit,
    timeoutMs: number = 6000
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  private extractByPath(obj: any, dotPath?: string): any {
    if (!dotPath || !obj || typeof obj !== 'object') return undefined;
    return dotPath.split('.').reduce((acc, part) => (acc !== undefined && acc !== null ? acc[part] : undefined), obj);
  }

  public async testConnection(config: HttpWebhookProviderConfig): Promise<ConnectionTestResult> {
    const start = Date.now();
    const targetUrl = (config.statusUrl || config.turnOnUrl || '').trim();

    if (!targetUrl) {
      return {
        ok: false,
        providerType: this.providerType,
        latencyMs: 0,
        message: 'URL Endpoint (Status URL atau Turn ON URL) belum diisi.',
      };
    }

    try {
      new URL(targetUrl);
    } catch {
      return {
        ok: false,
        providerType: this.providerType,
        latencyMs: 0,
        message: `Format URL tidak valid: '${targetUrl}'`,
      };
    }

    try {
      // Only send GET/HEAD to statusUrl; if only turnOnUrl is given, probe origin with HEAD so we don't accidentally toggle
      const probeUrl = config.statusUrl ? config.statusUrl.trim() : new URL(targetUrl).origin;
      const probeMethod = config.statusUrl ? 'GET' : 'HEAD';

      const resp = await this.fetchWithTimeout(probeUrl, {
        method: probeMethod,
        headers: config.headers || {},
      });

      const latencyMs = Date.now() - start;

      if (!resp.ok && resp.status !== 405) {
        return {
          ok: false,
          providerType: this.providerType,
          latencyMs,
          message: `Endpoint merespons HTTP ${resp.status} (${resp.statusText}).`,
        };
      }

      let remoteState: string | undefined;
      if (config.statusUrl) {
        const text = await resp.text().catch(() => '');
        try {
          const json = JSON.parse(text);
          const extracted = this.extractByPath(json, config.statusPath);
          remoteState = extracted !== undefined ? String(extracted) : text.slice(0, 80);
        } catch {
          remoteState = text.slice(0, 80);
        }
      }

      return {
        ok: true,
        providerType: this.providerType,
        latencyMs,
        message: config.statusUrl
          ? `Endpoint status aktif (HTTP ${resp.status}, nilai: ${remoteState || 'OK'}).`
          : `Host endpoint dapat dijangkau (HTTP ${resp.status}).`,
        remoteState,
      };
    } catch (err: any) {
      const latencyMs = Date.now() - start;
      return {
        ok: false,
        providerType: this.providerType,
        latencyMs,
        message:
          err?.name === 'AbortError'
            ? 'Koneksi timeout (> 6 detik).'
            : err?.message || 'Gagal menghubungi URL endpoint.',
      };
    }
  }

  public async getDeviceState(deviceId: string): Promise<DeviceProviderState> {
    const device = await prisma.device.findUnique({ where: { id: deviceId } });
    if (!device) throw new Error(`Device '${deviceId}' not found.`);

    const pConfig = (device.providerConfig as HttpWebhookProviderConfig) || {};
    const existingCfg = (device.configuration as Record<string, any>) || {};

    if (!pConfig.statusUrl) {
      return {
        deviceId: device.id,
        providerType: this.providerType,
        connectionStatus: pConfig.turnOnUrl ? 'ONLINE' : 'OFFLINE',
        status: device.status,
        configuration: existingCfg,
        lastSeenAt: device.lastSeenAt || device.updatedAt,
        isSimulated: false,
        metadata: {
          controlMode: pConfig.controlMode || 'DIRECT',
          note: 'Status URL tidak dikonfigurasi; menggunakan status terakhir di database.',
        },
      };
    }

    const test = await this.testConnection(pConfig);
    if (!test.ok) {
      this.activeErrors++;
      this.lastError = test.message;
      if (device.connectionStatus !== 'OFFLINE') {
        await prisma.device
          .update({
            where: { id: deviceId },
            data: { connectionStatus: 'OFFLINE' },
          })
          .catch(() => {});
      }
      return {
        deviceId: device.id,
        providerType: this.providerType,
        connectionStatus: 'OFFLINE',
        status: device.status,
        configuration: existingCfg,
        lastSeenAt: device.lastSeenAt || device.updatedAt,
        isSimulated: false,
        metadata: { error: test.message },
      };
    }

    const expectedOn = (pConfig.onValue || 'true').toLowerCase();
    const actual = (test.remoteState || '').toLowerCase();
    const isOn = actual === expectedOn || actual === 'on' || actual === '1' || actual === 'true';
    const nextConfig = { ...existingCfg, power: isOn };
    const nextStatus = isOn ? 'ON' : 'OFF';

    await prisma.device.update({
      where: { id: deviceId },
      data: {
        status: nextStatus,
        configuration: nextConfig,
        connectionStatus: 'ONLINE',
        lastSeenAt: new Date(),
      },
    });

    return {
      deviceId: device.id,
      providerType: this.providerType,
      connectionStatus: 'ONLINE',
      status: nextStatus,
      configuration: nextConfig,
      lastSeenAt: new Date(),
      isSimulated: false,
      metadata: {
        controlMode: pConfig.controlMode || 'DIRECT',
        remoteState: test.remoteState,
      },
    };
  }

  public async executeCommand(
    deviceId: string,
    command: StandardizedDeviceCommand
  ): Promise<DeviceCommandResult> {
    const device = await prisma.device.findUnique({ where: { id: deviceId } });
    if (!device) throw new Error(`Device '${deviceId}' not found.`);

    const pConfig = (device.providerConfig as HttpWebhookProviderConfig) || {};
    const existingCfg = (device.configuration as Record<string, any>) || {};
    const cmdType = (command.commandType || '').toUpperCase();
    const payload = command.payload || {};

    const isPowerCmd = ['SET_POWER', 'TURN_ON', 'TURN_OFF', 'TOGGLE_POWER', 'LOCK', 'UNLOCK'].includes(cmdType);
    if (pConfig.controlMode === 'POWER_PROXY' && !isPowerCmd) {
      throw new Error(
        `Perangkat ini menggunakan mode Smart Plug (POWER_PROXY) sehingga hanya mendukung perintah ON/OFF, bukan '${cmdType}'.`
      );
    }

    const targetPower =
      cmdType === 'TURN_ON' || cmdType === 'LOCK'
        ? true
        : cmdType === 'TURN_OFF' || cmdType === 'UNLOCK'
        ? false
        : cmdType === 'TOGGLE_POWER'
        ? !(existingCfg.power ?? device.status === 'ON')
        : Boolean(payload.power ?? true);

    const targetUrl = (targetPower ? pConfig.turnOnUrl : pConfig.turnOffUrl)?.trim();
    if (!targetUrl) {
      throw new Error(
        `URL ${targetPower ? 'Turn ON' : 'Turn OFF'} belum dikonfigurasi pada pengaturan HTTP Webhook perangkat ini.`
      );
    }

    const method = pConfig.method || 'POST';
    const rawBody = targetPower ? pConfig.turnOnBody : pConfig.turnOffBody;
    const headers: Record<string, string> = {
      ...(pConfig.headers || {}),
    };

    let bodyStr: string | undefined;
    if (method !== 'GET' && rawBody !== undefined && rawBody !== '') {
      if (typeof rawBody === 'string') {
        bodyStr = rawBody;
      } else {
        bodyStr = JSON.stringify(rawBody);
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'application/json';
        }
      }
    }

    const resp = await this.fetchWithTimeout(targetUrl, {
      method,
      headers,
      ...(bodyStr !== undefined ? { body: bodyStr } : {}),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      this.activeErrors++;
      this.lastError = `HTTP ${resp.status}: ${errText || resp.statusText}`;
      throw new Error(`Webhook gagal dieksekusi (${this.lastError})`);
    }

    const nextConfig = { ...existingCfg, power: targetPower };
    const nextStatus =
      cmdType === 'LOCK' ? 'LOCKED' : cmdType === 'UNLOCK' ? 'UNLOCKED' : targetPower ? 'ON' : 'OFF';

    await prisma.device.update({
      where: { id: deviceId },
      data: {
        status: nextStatus,
        configuration: nextConfig,
        connectionStatus: 'ONLINE',
        integrationStatus: 'ONLINE',
        lastSeenAt: new Date(),
      },
    });

    return {
      commandId: command.id || `http-cmd-${Date.now()}`,
      deviceId,
      status: 'SUCCESS',
      appliedConfig: nextConfig,
      resultingStatus: nextStatus,
      completedAt: new Date(),
    };
  }

  public getStatus(): ProviderStatus {
    return {
      providerType: this.providerType,
      name: this.name,
      isInitialized: this.isInitialized,
      isRunning: this.isRunning,
      isHardware: this.isHardware,
      managedDevicesCount: 0,
      activeErrors: this.activeErrors,
      lastError: this.lastError,
      startedAt: this.startedAt,
      metadata: {
        protocol: 'HTTP / REST Webhook',
        supportsPowerProxy: true,
      },
    };
  }

  public async healthCheck(): Promise<ProviderHealthCheck> {
    return {
      providerType: this.providerType,
      isHealthy: this.isInitialized,
      message: this.isInitialized
        ? 'HTTP Webhook Provider siap digunakan.'
        : 'HTTP Webhook Provider belum diinisialisasi.',
      timestamp: new Date(),
    };
  }
}
