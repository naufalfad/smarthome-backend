import { prisma } from '../../services/db.service.js';
import {
  IDeviceProvider,
  DeviceProviderState,
  StandardizedDeviceCommand,
  DeviceCommandResult,
  ProviderStatus,
  ProviderHealthCheck,
} from '../device-provider.types.js';

export interface HomeAssistantProviderConfig {
  baseUrl?: string;
  accessToken?: string;
  entityId?: string;
  controlMode?: 'DIRECT' | 'POWER_PROXY';
}

export interface ConnectionTestResult {
  ok: boolean;
  providerType: string;
  latencyMs: number;
  message: string;
  remoteState?: string;
  attributes?: Record<string, any>;
}

/**
 * HOME ASSISTANT BRIDGE PROVIDER
 * Connects to any Home Assistant instance via REST API (/api/states & /api/services),
 * enabling multi-brand control (Tuya, Bardi, Smart Life, Sonoff, Zigbee, ESPHome)
 * and Smart Plug POWER_PROXY control for legacy appliances.
 */
export class HomeAssistantProvider implements IDeviceProvider {
  public readonly providerType = 'HOME_ASSISTANT';
  public readonly name = 'Home Assistant Bridge (Tuya / Zigbee / Multi-Brand)';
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

  private normalizeBaseUrl(url: string): string {
    return url.trim().replace(/\/+$/, '');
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

  /**
   * Tests connectivity to Home Assistant API & optionally checks a specific entity_id.
   */
  public async testConnection(config: HomeAssistantProviderConfig): Promise<ConnectionTestResult> {
    const start = Date.now();
    const baseUrl = config.baseUrl ? this.normalizeBaseUrl(config.baseUrl) : '';
    const token = (config.accessToken || '').trim();
    const entityId = (config.entityId || '').trim();

    if (!baseUrl) {
      return {
        ok: false,
        providerType: this.providerType,
        latencyMs: 0,
        message: 'Base URL Home Assistant belum diisi (contoh: http://192.168.1.50:8123).',
      };
    }
    if (!token) {
      return {
        ok: false,
        providerType: this.providerType,
        latencyMs: 0,
        message: 'Long-Lived Access Token Home Assistant belum diisi.',
      };
    }

    const endpoint = entityId
      ? `${baseUrl}/api/states/${encodeURIComponent(entityId)}`
      : `${baseUrl}/api/`;

    try {
      const resp = await this.fetchWithTimeout(endpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });

      const latencyMs = Date.now() - start;

      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        return {
          ok: false,
          providerType: this.providerType,
          latencyMs,
          message:
            resp.status === 401
              ? 'Token Home Assistant tidak valid atau kadaluarsa (HTTP 401).'
              : resp.status === 404 && entityId
              ? `Entity '${entityId}' tidak ditemukan di Home Assistant (HTTP 404).`
              : `Home Assistant merespons HTTP ${resp.status}: ${text || resp.statusText}`,
        };
      }

      const json = (await resp.json()) as Record<string, any>;
      if (entityId) {
        return {
          ok: true,
          providerType: this.providerType,
          latencyMs,
          message: `Terhubung ke entity '${entityId}' (status: ${json.state}).`,
          remoteState: json.state,
          attributes: json.attributes || {},
        };
      }

      return {
        ok: true,
        providerType: this.providerType,
        latencyMs,
        message: `Terhubung ke Home Assistant API (${json.message || 'OK'}).`,
      };
    } catch (err: any) {
      const latencyMs = Date.now() - start;
      const reason =
        err?.name === 'AbortError'
          ? 'Koneksi timeout (> 6 detik). Pastikan server backend satu jaringan dengan Home Assistant.'
          : err?.message || 'Gagal menghubungi Home Assistant.';
      return {
        ok: false,
        providerType: this.providerType,
        latencyMs,
        message: reason,
      };
    }
  }

  public async getDeviceState(deviceId: string): Promise<DeviceProviderState> {
    const device = await prisma.device.findUnique({ where: { id: deviceId } });
    if (!device) {
      throw new Error(`Device '${deviceId}' not found.`);
    }

    const pConfig = (device.providerConfig as HomeAssistantProviderConfig) || {};
    const existingCfg = (device.configuration as Record<string, any>) || {};

    if (!pConfig.baseUrl || !pConfig.accessToken || !pConfig.entityId) {
      return {
        deviceId: device.id,
        providerType: this.providerType,
        connectionStatus: 'OFFLINE',
        status: device.status,
        configuration: existingCfg,
        lastSeenAt: device.lastSeenAt || device.updatedAt,
        isSimulated: false,
        metadata: {
          error: 'Konfigurasi Home Assistant (baseUrl / accessToken / entityId) belum lengkap.',
          controlMode: pConfig.controlMode || 'DIRECT',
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
        metadata: { error: test.message, controlMode: pConfig.controlMode || 'DIRECT' },
      };
    }

    const remoteState = (test.remoteState || '').toLowerCase();
    const attrs = test.attributes || {};
    const isSensorEntity = Boolean(pConfig.entityId?.startsWith('sensor.'));
    const numericSensorVal = isSensorEntity && !Number.isNaN(Number(remoteState)) ? Number(remoteState) : null;
    const sensorUnit = String(attrs.unit_of_measurement || '').toLowerCase();
    const isOn = isSensorEntity
      ? !['unavailable', 'unknown'].includes(remoteState)
      : !['off', 'unavailable', 'unknown', 'unlocked'].includes(remoteState);
    const nextConfig: Record<string, any> = {
      ...existingCfg,
      ...(!isSensorEntity ? { power: remoteState === 'locked' ? existingCfg.power : isOn } : {}),
      ...(numericSensorVal !== null
        ? {
            ...(sensorUnit === 'w' ? { powerWatts: numericSensorVal } : {}),
            ...(sensorUnit === 'kw' ? { powerWatts: Math.round(numericSensorVal * 1000) } : {}),
            ...(sensorUnit === 'kwh' ? { energyKwh: numericSensorVal } : {}),
            ...(sensorUnit === 'v' ? { voltageVolts: numericSensorVal } : {}),
            ...(sensorUnit === 'a' ? { currentAmperes: numericSensorVal } : {}),
            ...(sensorUnit === 'l/min' || sensorUnit === 'lpm' ? { flowRateLpm: numericSensorVal } : {}),
            ...(sensorUnit === 'm³' || sensorUnit === 'm3' ? { waterCubicMeters: numericSensorVal } : {}),
            ...(sensorUnit === 'l' ? { waterLiters: numericSensorVal } : {}),
            ...(sensorUnit === '°c' || sensorUnit === 'c' ? { temperature: numericSensorVal } : {}),
            ...(sensorUnit === '%' ? { humidity: numericSensorVal } : {}),
          }
        : {}),
      ...(attrs.power !== undefined && typeof attrs.power === 'number' ? { powerWatts: attrs.power } : {}),
      ...(attrs.voltage !== undefined ? { voltageVolts: Number(attrs.voltage) } : {}),
      ...(attrs.current !== undefined ? { currentAmperes: Number(attrs.current) } : {}),
      ...(attrs.energy !== undefined ? { energyKwh: Number(attrs.energy) } : {}),
      ...(remoteState === 'locked' || remoteState === 'unlocked'
        ? { lockState: remoteState.toUpperCase() }
        : {}),
      ...(attrs.temperature !== undefined
        ? { temperature: attrs.temperature, targetTemperature: attrs.temperature }
        : {}),
      ...(attrs.current_temperature !== undefined
        ? { currentTemperature: attrs.current_temperature }
        : {}),
      ...(pConfig.entityId?.startsWith('climate.') &&
      remoteState &&
      !['off', 'unavailable', 'unknown'].includes(remoteState)
        ? { mode: remoteState === 'fan_only' ? 'FAN' : remoteState.toUpperCase() }
        : {}),
      ...(attrs.fan_mode !== undefined ? { fanSpeed: String(attrs.fan_mode).toUpperCase() } : {}),
      ...(pConfig.entityId?.startsWith('camera.')
        ? {
            streamStatus:
              remoteState === 'streaming' || remoteState === 'recording'
                ? 'STREAMING'
                : isOn
                ? 'ONLINE'
                : 'OFFLINE',
          }
        : {}),
      ...(attrs.brightness !== undefined
        ? { brightness: Math.round((attrs.brightness / 255) * 100) }
        : {}),
      ...(pConfig.entityId?.startsWith('cover.')
        ? {
            ...(attrs.current_position !== undefined
              ? {
                  position: Math.max(0, Math.min(100, Math.round(Number(attrs.current_position)))),
                  power: Number(attrs.current_position) > 0,
                }
              : {
                  position: remoteState === 'open' || remoteState === 'opening' ? 100 : 0,
                }),
            command:
              remoteState === 'open' || remoteState === 'opening'
                ? 'OPEN'
                : remoteState === 'closed' || remoteState === 'closing'
                ? 'CLOSE'
                : existingCfg.command || 'STOP',
          }
        : {}),
    };
    const nextStatus =
      remoteState === 'locked'
        ? 'LOCKED'
        : remoteState === 'unlocked'
        ? 'UNLOCKED'
        : isOn
        ? 'ON'
        : 'OFF';

    await prisma.device.update({
      where: { id: deviceId },
      data: {
        status: nextStatus,
        configuration: nextConfig,
        connectionStatus: 'ONLINE',
        integrationStatus: 'INTEGRATED',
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
        entityId: pConfig.entityId,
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
    if (!device) {
      throw new Error(`Device '${deviceId}' not found.`);
    }

    const pConfig = (device.providerConfig as HomeAssistantProviderConfig) || {};
    const existingCfg = (device.configuration as Record<string, any>) || {};
    const baseUrl = pConfig.baseUrl ? this.normalizeBaseUrl(pConfig.baseUrl) : '';
    const token = (pConfig.accessToken || '').trim();
    const entityId = (pConfig.entityId || '').trim();
    const controlMode = pConfig.controlMode || 'DIRECT';

    if (!baseUrl || !token || !entityId) {
      throw new Error(
        'Konfigurasi Home Assistant belum lengkap (isi Base URL, Access Token, dan Entity ID terlebih dahulu).'
      );
    }

    const domain = entityId.includes('.') ? entityId.split('.')[0] : 'switch';
    const cmdType = (command.commandType || '').toUpperCase();
    const payload = command.payload || {};

    let service = '';
    const serviceData: Record<string, any> = { entity_id: entityId };
    const nextConfig: Record<string, any> = { ...existingCfg };
    let nextStatus = device.status;

    if (cmdType === 'SET_POWER' || cmdType === 'TURN_ON' || cmdType === 'TURN_OFF' || cmdType === 'TOGGLE_POWER') {
      const targetPower =
        cmdType === 'TURN_ON'
          ? true
          : cmdType === 'TURN_OFF'
          ? false
          : cmdType === 'TOGGLE_POWER'
          ? !(existingCfg.power ?? device.status === 'ON')
          : Boolean(payload.power);

      service = targetPower ? 'turn_on' : 'turn_off';
      nextConfig.power = targetPower;
      nextStatus = targetPower ? 'ON' : 'OFF';
    } else if (controlMode === 'POWER_PROXY') {
      throw new Error(
        `Perangkat ini menggunakan mode Smart Plug (POWER_PROXY) sehingga hanya mendukung kontrol ON/OFF, bukan '${cmdType}'.`
      );
    } else if (cmdType === 'SET_BRIGHTNESS') {
      const brightness = Math.max(0, Math.min(100, Number(payload.brightness ?? 100)));
      service = brightness > 0 ? 'turn_on' : 'turn_off';
      if (brightness > 0) serviceData.brightness_pct = brightness;
      nextConfig.brightness = brightness;
      nextConfig.power = brightness > 0;
      nextStatus = brightness > 0 ? 'ON' : 'OFF';
    } else if (cmdType === 'SET_TEMPERATURE') {
      const temp = Number(payload.temperature ?? 24);
      service = domain === 'climate' ? 'set_temperature' : 'turn_on';
      if (domain === 'climate') serviceData.temperature = temp;
      nextConfig.temperature = temp;
      nextConfig.power = true;
      nextStatus = 'ON';
    } else if (cmdType === 'LOCK' || cmdType === 'UNLOCK' || cmdType === 'TOGGLE_LOCK') {
      const targetLock =
        cmdType === 'LOCK'
          ? true
          : cmdType === 'UNLOCK'
          ? false
          : existingCfg.lockState !== 'LOCKED';
      service = domain === 'lock' ? (targetLock ? 'lock' : 'unlock') : targetLock ? 'turn_on' : 'turn_off';
      nextConfig.lockState = targetLock ? 'LOCKED' : 'UNLOCKED';
      nextStatus = targetLock ? 'LOCKED' : 'UNLOCKED';
    } else if (domain === 'climate' && payload.mode !== undefined) {
      const upperMode = String(payload.mode).toUpperCase();
      if (upperMode === 'OFF') {
        service = 'turn_off';
        nextConfig.power = false;
        nextStatus = 'OFF';
      } else {
        service = 'set_hvac_mode';
        serviceData.hvac_mode = upperMode === 'FAN' ? 'fan_only' : upperMode.toLowerCase();
        nextConfig.mode = upperMode === 'FAN_ONLY' ? 'FAN' : upperMode;
        nextConfig.power = true;
        nextStatus = 'ON';
      }
    } else if (domain === 'climate' && payload.fanSpeed !== undefined) {
      service = 'set_fan_mode';
      serviceData.fan_mode = String(payload.fanSpeed).toLowerCase();
      nextConfig.fanSpeed = String(payload.fanSpeed).toUpperCase();
      nextConfig.power = true;
      nextStatus = 'ON';
    } else if (cmdType === 'PTZ_MOVE') {
      Object.assign(nextConfig, {
        ...(payload.panAngle !== undefined ? { panAngle: Number(payload.panAngle) } : {}),
        ...(payload.tiltAngle !== undefined ? { tiltAngle: Number(payload.tiltAngle) } : {}),
      });
      if (domain === 'camera') {
        // Attempt Home Assistant ONVIF PTZ service if available; otherwise persist PTZ angles gracefully
        const panDir = payload.panDelta < 0 ? 'LEFT' : payload.panDelta > 0 ? 'RIGHT' : undefined;
        const tiltDir = payload.tiltDelta < 0 ? 'UP' : payload.tiltDelta > 0 ? 'DOWN' : undefined;
        try {
          await this.fetchWithTimeout(`${baseUrl}/api/services/onvif/ptz`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              entity_id: entityId,
              ...(panDir ? { pan: panDir } : {}),
              ...(tiltDir ? { tilt: tiltDir } : {}),
              move_mode: 'ContinuousMove',
            }),
          });
        } catch {
          // Non-ONVIF Generic Camera: keep local pan/tilt state updated without failing
        }
      }
      await prisma.device.update({
        where: { id: deviceId },
        data: {
          configuration: nextConfig,
          connectionStatus: 'ONLINE',
          integrationStatus: 'ONLINE',
          lastSeenAt: new Date(),
        },
      });
      return {
        commandId: command.id || `ha-ptz-${Date.now()}`,
        deviceId,
        status: 'SUCCESS',
        appliedConfig: nextConfig,
        resultingStatus: nextStatus,
        completedAt: new Date(),
      };
    } else if (domain === 'cover') {
      if (payload.position !== undefined) {
        const pos = Math.max(0, Math.min(100, Math.round(Number(payload.position))));
        service = 'set_cover_position';
        serviceData.position = pos;
        nextConfig.position = pos;
        nextConfig.power = pos > 0;
        nextConfig.command = pos > 0 ? 'OPEN' : 'CLOSE';
        nextStatus = pos > 0 ? 'ON' : 'OFF';
      } else {
        const cmd = String(payload.command || (cmdType === 'TURN_OFF' ? 'CLOSE' : 'OPEN')).toUpperCase();
        if (cmd === 'CLOSE') {
          service = 'close_cover';
          nextConfig.position = 0;
          nextConfig.command = 'CLOSE';
          nextConfig.power = false;
          nextStatus = 'OFF';
        } else if (cmd === 'STOP') {
          service = 'stop_cover';
          nextConfig.command = 'STOP';
        } else {
          service = 'open_cover';
          nextConfig.position = 100;
          nextConfig.command = 'OPEN';
          nextConfig.power = true;
          nextStatus = 'ON';
        }
      }
    } else if (domain === 'camera') {
      // Generic Camera / HA camera entities often do not expose camera/turn_on for config tweaks (nightVision, storageMode, etc.)
      Object.assign(nextConfig, payload);
      await prisma.device.update({
        where: { id: deviceId },
        data: {
          configuration: nextConfig,
          connectionStatus: 'ONLINE',
          integrationStatus: 'ONLINE',
          lastSeenAt: new Date(),
        },
      });
      return {
        commandId: command.id || `ha-cam-${Date.now()}`,
        deviceId,
        status: 'SUCCESS',
        appliedConfig: nextConfig,
        resultingStatus: nextStatus,
        completedAt: new Date(),
      };
    } else {
      service = 'turn_on';
      Object.assign(nextConfig, payload);
    }

    const endpoint = `${baseUrl}/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`;

    const resp = await this.fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(serviceData),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      this.activeErrors++;
      this.lastError = `HTTP ${resp.status}: ${errText || resp.statusText}`;
      throw new Error(`Home Assistant menolak perintah (${this.lastError})`);
    }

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
      commandId: command.id || `ha-cmd-${Date.now()}`,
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
        protocol: 'Home Assistant REST API',
        supportsPowerProxy: true,
      },
    };
  }

  public async healthCheck(): Promise<ProviderHealthCheck> {
    return {
      providerType: this.providerType,
      isHealthy: this.isInitialized,
      message: this.isInitialized
        ? 'Home Assistant Bridge Provider siap menerima konfigurasi entity per perangkat.'
        : 'Home Assistant Bridge Provider belum diinisialisasi.',
      timestamp: new Date(),
    };
  }
}
