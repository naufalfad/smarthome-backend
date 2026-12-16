import mqtt, { MqttClient } from 'mqtt';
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

export interface MqttProviderConfig {
  brokerUrl?: string;
  username?: string;
  password?: string;
  commandTopic?: string;
  stateTopic?: string;
  availabilityTopic?: string;
  payloadFormat?: 'JSON' | 'RAW';
  onPayload?: string;
  offPayload?: string;
  controlMode?: 'DIRECT' | 'POWER_PROXY';
}

/**
 * MQTT BROKER PROVIDER (Mosquitto / ESP32 / Tasmota / Zigbee2MQTT)
 * Maintains persistent pooled MQTT connections, subscribes to device stateTopics
 * for instant real-time push updates, and publishes standardized commands to commandTopics.
 */
export class MqttProvider implements IDeviceProvider {
  public readonly providerType = 'MQTT';
  public readonly name = 'MQTT Broker (Mosquitto / ESP32 / Tasmota / Zigbee2MQTT)';
  public readonly isHardware = true;

  private isInitialized = false;
  private isRunning = false;
  private startedAt: Date | null = null;
  private activeErrors = 0;
  private lastError: string | null = null;

  // Pool of persistent clients keyed by brokerUrl|username
  private clients: Map<string, MqttClient> = new Map();
  // Map of stateTopic -> Set<deviceId> for incoming push updates
  private topicDeviceMap: Map<string, Set<string>> = new Map();
  // Map of availabilityTopic (LWT) -> Set<deviceId> for online/offline hardware detection
  private availabilityTopicDeviceMap: Map<string, Set<string>> = new Map();

  public async initialize(): Promise<void> {
    this.isInitialized = true;
  }

  public async start(): Promise<void> {
    if (!this.isInitialized) await this.initialize();
    this.isRunning = true;
    this.startedAt = new Date();
    await this.refreshSubscriptions().catch((err) => {
      console.warn('⚠️ [MqttProvider] Initial subscription notice:', err?.message);
    });
  }

  public async stop(): Promise<void> {
    this.isRunning = false;
    for (const client of this.clients.values()) {
      try {
        client.end(true);
      } catch {
        // ignore close errors
      }
    }
    this.clients.clear();
    this.topicDeviceMap.clear();
  }

  private normalizeBrokerUrl(url?: string): string {
    const trimmed = (url || '').trim();
    if (!trimmed) return '';
    if (!/^[a-zA-Z]+:\/\//.test(trimmed)) {
      return `mqtt://${trimmed}`;
    }
    return trimmed;
  }

  private getClientKey(brokerUrl: string, username?: string, password?: string): string {
    return `${brokerUrl}|${username || ''}|${password || ''}`;
  }

  private getOrCreateClient(brokerUrl: string, username?: string, password?: string): MqttClient {
    const key = this.getClientKey(brokerUrl, username, password);
    const existing = this.clients.get(key);
    if (existing) return existing;

    const client = mqtt.connect(brokerUrl, {
      ...(username ? { username: username.trim() } : {}),
      ...(password ? { password } : {}),
      reconnectPeriod: 5000,
      connectTimeout: 6000,
      clean: true,
    });

    client.on('connect', () => {
      // Re-subscribe to all state & availability topics associated with this broker
      for (const topic of this.topicDeviceMap.keys()) {
        client.subscribe(topic, { qos: 1 }, () => {});
      }
      for (const availTopic of this.availabilityTopicDeviceMap.keys()) {
        client.subscribe(availTopic, { qos: 1 }, () => {});
      }
    });

    client.on('message', (topic, messageBuffer) => {
      this.handleIncomingMessage(topic, messageBuffer.toString('utf-8')).catch((err) => {
        console.warn(`⚠️ [MqttProvider] Error handling message on '${topic}':`, err?.message);
      });
    });

    client.on('error', (err) => {
      this.activeErrors++;
      this.lastError = err?.message || 'MQTT connection error';
    });

    client.on('offline', () => {
      this.markBrokerDevicesOffline(brokerUrl).catch(() => {});
    });

    client.on('close', () => {
      this.markBrokerDevicesOffline(brokerUrl).catch(() => {});
    });

    this.clients.set(key, client);
    return client;
  }

  private async markBrokerDevicesOffline(brokerUrl: string): Promise<void> {
    const mqttDevices = await prisma.device.findMany({
      where: { providerType: this.providerType },
      select: { id: true, providerConfig: true, connectionStatus: true },
    });
    const toOfflineIds = mqttDevices
      .filter((dev) => {
        const cfg = (dev.providerConfig as MqttProviderConfig) || {};
        return this.normalizeBrokerUrl(cfg.brokerUrl) === brokerUrl && dev.connectionStatus !== 'OFFLINE';
      })
      .map((d) => d.id);

    if (toOfflineIds.length > 0) {
      await prisma.device.updateMany({
        where: { id: { in: toOfflineIds } },
        data: { connectionStatus: 'OFFLINE' },
      });
    }
  }

  /**
   * Refreshes subscriptions for all devices configured with providerType === 'MQTT'.
   */
  public async refreshSubscriptions(): Promise<void> {
    const mqttDevices = await prisma.device.findMany({
      where: { providerType: this.providerType },
      select: { id: true, providerConfig: true },
    });

    this.topicDeviceMap.clear();
    this.availabilityTopicDeviceMap.clear();

    for (const dev of mqttDevices) {
      const cfg = (dev.providerConfig as MqttProviderConfig) || {};
      const brokerUrl = this.normalizeBrokerUrl(cfg.brokerUrl);
      const stateTopic = (cfg.stateTopic || '').trim();
      const availabilityTopic = (cfg.availabilityTopic || '').trim();
      if (!brokerUrl || (!stateTopic && !availabilityTopic)) continue;

      const client = this.getOrCreateClient(brokerUrl, cfg.username, cfg.password);

      if (stateTopic) {
        if (!this.topicDeviceMap.has(stateTopic)) {
          this.topicDeviceMap.set(stateTopic, new Set());
        }
        this.topicDeviceMap.get(stateTopic)!.add(dev.id);
        if (client.connected) {
          client.subscribe(stateTopic, { qos: 1 }, () => {});
        }
      }

      if (availabilityTopic) {
        if (!this.availabilityTopicDeviceMap.has(availabilityTopic)) {
          this.availabilityTopicDeviceMap.set(availabilityTopic, new Set());
        }
        this.availabilityTopicDeviceMap.get(availabilityTopic)!.add(dev.id);
        if (client.connected) {
          client.subscribe(availabilityTopic, { qos: 1 }, () => {});
        }
      }
    }
  }

  private async handleIncomingMessage(topic: string, rawPayload: string): Promise<void> {
    const trimmed = rawPayload.trim();
    const upper = trimmed.toUpperCase();

    let parsed: Record<string, any> | null = null;
    try {
      const obj = JSON.parse(rawPayload);
      if (obj && typeof obj === 'object') parsed = obj;
    } catch {
      parsed = null;
    }

    // 1. Handle Availability / LWT Topic updates (online/offline hardware detection)
    const availDeviceIds = this.availabilityTopicDeviceMap.get(topic);
    if (availDeviceIds && availDeviceIds.size > 0) {
      const availRaw = parsed
        ? String(parsed.status ?? parsed.state ?? parsed.availability ?? parsed.online ?? '').toUpperCase()
        : upper;
      const isOffline = ['OFFLINE', 'FALSE', '0', 'DEAD', 'DISCONNECTED'].includes(availRaw);
      const isOnline = ['ONLINE', 'TRUE', '1', 'ALIVE', 'CONNECTED'].includes(availRaw);

      if (isOffline || isOnline) {
        await prisma.device.updateMany({
          where: { id: { in: Array.from(availDeviceIds) } },
          data: {
            connectionStatus: isOnline ? 'ONLINE' : 'OFFLINE',
            ...(isOnline ? { lastSeenAt: new Date() } : {}),
          },
        });
      }
    }

    // 2. Handle State Topic updates
    const deviceIds = this.topicDeviceMap.get(topic);
    if (!deviceIds || deviceIds.size === 0) return;

    for (const deviceId of deviceIds) {
      const device = await prisma.device.findUnique({ where: { id: deviceId } });
      if (!device) continue;

      const existingCfg = (device.configuration as Record<string, any>) || {};
      const nextCfg: Record<string, any> = { ...existingCfg };
      let nextStatus = device.status;

      if (parsed) {
        const rawState = String(
          parsed.state ?? parsed.POWER ?? parsed.power ?? ''
        ).toUpperCase();

        if (rawState === 'LOCKED' || rawState === 'LOCK') {
          nextCfg.lockState = 'LOCKED';
          nextStatus = 'LOCKED';
        } else if (rawState === 'UNLOCKED' || rawState === 'UNLOCK') {
          nextCfg.lockState = 'UNLOCKED';
          nextStatus = 'UNLOCKED';
        } else if (typeof parsed.power === 'boolean') {
          nextCfg.power = parsed.power;
          nextStatus = parsed.power ? 'ON' : 'OFF';
        } else if (rawState === 'ON' || rawState === 'TRUE' || rawState === '1') {
          nextCfg.power = true;
          nextStatus = 'ON';
        } else if (rawState === 'OFF' || rawState === 'FALSE' || rawState === '0') {
          nextCfg.power = false;
          nextStatus = 'OFF';
        }

        if (parsed.brightness !== undefined) nextCfg.brightness = Number(parsed.brightness);
        const rawTargetTemp = parsed.targetTemperature ?? parsed.target_temperature;
        const rawCurrentTemp = parsed.currentTemperature ?? parsed.current_temperature;
        if (rawTargetTemp !== undefined) {
          nextCfg.targetTemperature = Number(rawTargetTemp);
        } else if (parsed.temperature !== undefined && rawCurrentTemp === undefined) {
          nextCfg.temperature = Number(parsed.temperature);
        }
        if (rawCurrentTemp !== undefined) {
          nextCfg.currentTemperature = Number(rawCurrentTemp);
          nextCfg.temperature = Number(rawCurrentTemp);
        }
        const rawMode = parsed.mode ?? parsed.hvac_mode;
        if (rawMode !== undefined) {
          const upperMode = String(rawMode).toUpperCase();
          if (upperMode === 'OFF') {
            nextCfg.power = false;
            nextStatus = 'OFF';
          } else {
            nextCfg.mode = upperMode === 'FAN_ONLY' ? 'FAN' : upperMode;
            if (parsed.power === undefined && parsed.state === undefined) {
              nextCfg.power = true;
              nextStatus = 'ON';
            }
          }
        }
        if (parsed.fanSpeed !== undefined || parsed.fan_mode !== undefined) {
          nextCfg.fanSpeed = String(parsed.fanSpeed ?? parsed.fan_mode).toUpperCase();
        }
        if (parsed.humidity !== undefined) nextCfg.humidity = Number(parsed.humidity);
        // Energy & Water Monitor telemetry fields
        const rawPowerWatts = parsed.powerWatts ?? parsed.watts ?? (typeof parsed.power === 'number' ? parsed.power : undefined);
        if (rawPowerWatts !== undefined) {
          nextCfg.powerWatts = Number(rawPowerWatts);
          nextStatus = 'ONLINE';
        }
        const rawVoltage = parsed.voltageVolts ?? parsed.voltage;
        if (rawVoltage !== undefined) nextCfg.voltageVolts = Number(rawVoltage);
        const rawCurrent = parsed.currentAmperes ?? parsed.current;
        if (rawCurrent !== undefined) nextCfg.currentAmperes = Number(rawCurrent);
        const rawEnergy = parsed.energyKwh ?? parsed.energy;
        if (rawEnergy !== undefined) {
          nextCfg.energyKwh = Number(rawEnergy);
          nextStatus = 'ONLINE';
        }
        const rawFlow = parsed.flowRateLpm ?? parsed.flow_rate;
        if (rawFlow !== undefined) {
          nextCfg.flowRateLpm = Number(rawFlow);
          nextStatus = 'ONLINE';
        }
        const rawCubic = parsed.waterCubicMeters ?? parsed.water_m3;
        if (rawCubic !== undefined) {
          nextCfg.waterCubicMeters = Number(rawCubic);
          nextStatus = 'ONLINE';
        }
        const rawLiters = parsed.waterLiters ?? parsed.liters;
        if (rawLiters !== undefined) nextCfg.waterLiters = Number(rawLiters);

        if (parsed.lockState !== undefined) {
          nextCfg.lockState = String(parsed.lockState).toUpperCase();
          nextStatus = nextCfg.lockState;
        }
        const rawPosition = parsed.position ?? parsed.current_position;
        if (rawPosition !== undefined && !Number.isNaN(Number(rawPosition))) {
          const pos = Math.max(0, Math.min(100, Math.round(Number(rawPosition))));
          nextCfg.position = pos;
          nextCfg.power = pos > 0;
          nextStatus = pos > 0 ? 'ON' : 'OFF';
        }
        if (parsed.command !== undefined) {
          nextCfg.command = String(parsed.command).toUpperCase();
        }
      } else {
        // Raw string payload ("ON", "OFF", "LOCKED", "UNLOCKED", "OPEN", "CLOSE", "STOP", or numeric sensor)
        if (upper === 'ON' || upper === 'TRUE' || upper === '1') {
          nextCfg.power = true;
          nextStatus = 'ON';
        } else if (upper === 'OFF' || upper === 'FALSE' || upper === '0') {
          nextCfg.power = false;
          nextStatus = 'OFF';
        } else if (upper === 'OPEN') {
          nextCfg.position = 100;
          nextCfg.command = 'OPEN';
          nextCfg.power = true;
          nextStatus = 'ON';
        } else if (upper === 'CLOSE' || upper === 'CLOSED') {
          nextCfg.position = 0;
          nextCfg.command = 'CLOSE';
          nextCfg.power = false;
          nextStatus = 'OFF';
        } else if (upper === 'STOP') {
          nextCfg.command = 'STOP';
          nextStatus = 'ONLINE';
        } else if (upper === 'LOCKED' || upper === 'LOCK') {
          nextCfg.lockState = 'LOCKED';
          nextStatus = 'LOCKED';
        } else if (upper === 'UNLOCKED' || upper === 'UNLOCK') {
          nextCfg.lockState = 'UNLOCKED';
          nextStatus = 'UNLOCKED';
        } else if (!Number.isNaN(Number(trimmed))) {
          const numVal = Number(trimmed);
          if (device.type === 'SMART_CURTAIN' || existingCfg.position !== undefined) {
            const pos = Math.max(0, Math.min(100, Math.round(numVal)));
            nextCfg.position = pos;
            nextCfg.command = pos > 0 ? 'OPEN' : 'CLOSE';
            nextCfg.power = pos > 0;
            nextStatus = pos > 0 ? 'ON' : 'OFF';
          } else {
            nextCfg.temperature = numVal;
            nextStatus = 'ONLINE';
          }
        }
      }

      await prisma.device.update({
        where: { id: deviceId },
        data: {
          status: nextStatus,
          configuration: nextCfg,
          connectionStatus: 'ONLINE',
          integrationStatus: 'INTEGRATED',
          lastSeenAt: new Date(),
        },
      });
    }
  }

  /**
   * Tests live TCP/MQTT connection & authentication to the target MQTT Broker.
   */
  public async testConnection(config: MqttProviderConfig): Promise<ConnectionTestResult> {
    const start = Date.now();
    const brokerUrl = this.normalizeBrokerUrl(config.brokerUrl);

    if (!brokerUrl) {
      return {
        ok: false,
        providerType: this.providerType,
        latencyMs: 0,
        message: 'Broker URL MQTT belum diisi (contoh: mqtt://127.0.0.1:1883).',
      };
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (res: ConnectionTestResult) => {
        if (settled) return;
        settled = true;
        try {
          testClient.end(true);
        } catch {
          // ignore
        }
        resolve(res);
      };

      const testClient = mqtt.connect(brokerUrl, {
        ...(config.username ? { username: config.username.trim() } : {}),
        ...(config.password ? { password: config.password } : {}),
        connectTimeout: 5000,
        reconnectPeriod: 0,
        clean: true,
      });

      const timer = setTimeout(() => {
        finish({
          ok: false,
          providerType: this.providerType,
          latencyMs: Date.now() - start,
          message: 'Koneksi ke MQTT Broker timeout (> 5 detik). Pastikan port 1883 aktif.',
        });
      }, 5200);

      testClient.on('connect', () => {
        clearTimeout(timer);
        const latencyMs = Date.now() - start;
        const topicNote = config.stateTopic
          ? ` (Subscribe state: ${config.stateTopic})`
          : '';
        finish({
          ok: true,
          providerType: this.providerType,
          latencyMs,
          message: `Terhubung & terautentikasi ke MQTT Broker ${brokerUrl}${topicNote}.`,
        });
      });

      testClient.on('error', (err) => {
        clearTimeout(timer);
        finish({
          ok: false,
          providerType: this.providerType,
          latencyMs: Date.now() - start,
          message: `Gagal terhubung ke MQTT Broker: ${err?.message || 'Cek URL / Username / Password.'}`,
        });
      });
    });
  }

  public async getDeviceState(deviceId: string): Promise<DeviceProviderState> {
    const device = await prisma.device.findUnique({ where: { id: deviceId } });
    if (!device) throw new Error(`Device '${deviceId}' not found.`);

    const cfg = (device.providerConfig as MqttProviderConfig) || {};
    const brokerUrl = this.normalizeBrokerUrl(cfg.brokerUrl);
    const existingCfg = (device.configuration as Record<string, any>) || {};

    if (!brokerUrl || !cfg.commandTopic) {
      return {
        deviceId: device.id,
        providerType: this.providerType,
        connectionStatus: 'OFFLINE',
        status: device.status,
        configuration: existingCfg,
        lastSeenAt: device.lastSeenAt || device.updatedAt,
        isSimulated: false,
        metadata: { error: 'Broker URL atau Command Topic MQTT belum diisi.' },
      };
    }

    const client = this.getOrCreateClient(brokerUrl, cfg.username, cfg.password);
    return {
      deviceId: device.id,
      providerType: this.providerType,
      connectionStatus: client.connected ? 'ONLINE' : 'OFFLINE',
      status: device.status,
      configuration: existingCfg,
      lastSeenAt: device.lastSeenAt || device.updatedAt,
      isSimulated: false,
      metadata: {
        brokerUrl,
        commandTopic: cfg.commandTopic,
        stateTopic: cfg.stateTopic,
        controlMode: cfg.controlMode || 'DIRECT',
      },
    };
  }

  public async executeCommand(
    deviceId: string,
    command: StandardizedDeviceCommand
  ): Promise<DeviceCommandResult> {
    const device = await prisma.device.findUnique({ where: { id: deviceId } });
    if (!device) throw new Error(`Device '${deviceId}' not found.`);

    const pConfig = (device.providerConfig as MqttProviderConfig) || {};
    const existingCfg = (device.configuration as Record<string, any>) || {};
    const brokerUrl = this.normalizeBrokerUrl(pConfig.brokerUrl);
    const commandTopic = (pConfig.commandTopic || '').trim();
    const controlMode = pConfig.controlMode || 'DIRECT';

    if (!brokerUrl || !commandTopic) {
      throw new Error(
        'Konfigurasi MQTT belum lengkap (isi Broker URL dan Command Topic terlebih dahulu).'
      );
    }

    const cmdType = (command.commandType || '').toUpperCase();
    const payload = command.payload || {};
    const nextConfig: Record<string, any> = { ...existingCfg };
    let nextStatus = device.status;
    let outgoingMessage = '';

    if (cmdType === 'SET_POWER' || cmdType === 'TURN_ON' || cmdType === 'TURN_OFF' || cmdType === 'TOGGLE_POWER') {
      const targetPower =
        cmdType === 'TURN_ON'
          ? true
          : cmdType === 'TURN_OFF'
          ? false
          : cmdType === 'TOGGLE_POWER'
          ? !(existingCfg.power ?? device.status === 'ON')
          : Boolean(payload.power);

      nextConfig.power = targetPower;
      nextStatus = targetPower ? 'ON' : 'OFF';

      if (pConfig.payloadFormat === 'RAW') {
        outgoingMessage = targetPower
          ? pConfig.onPayload || 'ON'
          : pConfig.offPayload || 'OFF';
      } else {
        const customPayload = targetPower ? pConfig.onPayload : pConfig.offPayload;
        outgoingMessage =
          customPayload && customPayload.trim().startsWith('{')
            ? customPayload.trim()
            : JSON.stringify({
                state: targetPower ? 'ON' : 'OFF',
                power: targetPower,
                ...(nextConfig.mode
                  ? {
                      mode:
                        String(nextConfig.mode).toUpperCase() === 'FAN'
                          ? 'fan_only'
                          : String(nextConfig.mode).toLowerCase(),
                    }
                  : {}),
                ...(nextConfig.fanSpeed ? { fanSpeed: String(nextConfig.fanSpeed).toLowerCase() } : {}),
                ...(nextConfig.targetTemperature !== undefined
                  ? { targetTemperature: nextConfig.targetTemperature }
                  : {}),
              });
      }
    } else if (controlMode === 'POWER_PROXY') {
      throw new Error(
        `Perangkat ini menggunakan mode Smart Plug (POWER_PROXY) sehingga hanya mendukung perintah ON/OFF, bukan '${cmdType}'.`
      );
    } else if (cmdType === 'SET_BRIGHTNESS') {
      const brightness = Math.max(0, Math.min(100, Number(payload.brightness ?? 100)));
      nextConfig.brightness = brightness;
      nextConfig.power = brightness > 0;
      nextStatus = brightness > 0 ? 'ON' : 'OFF';
      outgoingMessage = JSON.stringify({
        state: brightness > 0 ? 'ON' : 'OFF',
        power: brightness > 0,
        brightness,
      });
    } else if (cmdType === 'SET_TEMPERATURE') {
      const temp = Number(payload.targetTemperature ?? payload.temperature ?? 24);
      nextConfig.targetTemperature = temp;
      nextConfig.power = true;
      nextStatus = 'ON';
      outgoingMessage = JSON.stringify({
        state: 'ON',
        power: true,
        targetTemperature: temp,
        temperature: temp,
        ...(nextConfig.mode
          ? {
              mode:
                String(nextConfig.mode).toUpperCase() === 'FAN'
                  ? 'fan_only'
                  : String(nextConfig.mode).toLowerCase(),
            }
          : { mode: 'cool' }),
        ...(nextConfig.fanSpeed ? { fanSpeed: String(nextConfig.fanSpeed).toLowerCase() } : {}),
      });
    } else if (cmdType === 'LOCK' || cmdType === 'UNLOCK' || cmdType === 'TOGGLE_LOCK') {
      const targetLock =
        cmdType === 'LOCK'
          ? true
          : cmdType === 'UNLOCK'
          ? false
          : existingCfg.lockState !== 'LOCKED';
      nextConfig.lockState = targetLock ? 'LOCKED' : 'UNLOCKED';
      nextStatus = nextConfig.lockState;
      outgoingMessage =
        pConfig.payloadFormat === 'RAW'
          ? targetLock
            ? 'LOCK'
            : 'UNLOCK'
          : JSON.stringify({
              state: targetLock ? 'LOCK' : 'UNLOCK',
              lockState: nextConfig.lockState,
            });
    } else {
      Object.assign(nextConfig, payload);
      if (payload.mode !== undefined) {
        const upperMode = String(payload.mode).toUpperCase();
        if (upperMode === 'OFF') {
          nextConfig.power = false;
          nextStatus = 'OFF';
        } else {
          nextConfig.mode = upperMode === 'FAN_ONLY' ? 'FAN' : upperMode;
          nextConfig.power = true;
          nextStatus = 'ON';
        }
      }
      if (payload.fanSpeed !== undefined) {
        nextConfig.fanSpeed = String(payload.fanSpeed).toUpperCase();
      }
      if (payload.command !== undefined) {
        const cmd = String(payload.command).toUpperCase();
        nextConfig.command = cmd;
        if (cmd === 'OPEN' && payload.position === undefined) {
          nextConfig.position = 100;
          nextConfig.power = true;
          nextStatus = 'ON';
        } else if (cmd === 'CLOSE' && payload.position === undefined) {
          nextConfig.position = 0;
          nextConfig.power = false;
          nextStatus = 'OFF';
        }
      }
      if (payload.position !== undefined) {
        const pos = Math.max(0, Math.min(100, Math.round(Number(payload.position))));
        nextConfig.position = pos;
        nextConfig.power = pos > 0;
        nextStatus = pos > 0 ? 'ON' : 'OFF';
        if (payload.command === undefined) {
          nextConfig.command = pos > 0 ? 'OPEN' : 'CLOSE';
        }
      }
      const isPowerOn = Boolean(nextConfig.power ?? nextStatus === 'ON');
      outgoingMessage =
        pConfig.payloadFormat === 'RAW' && nextConfig.command
          ? String(nextConfig.command)
          : JSON.stringify({
              state: isPowerOn ? 'ON' : 'OFF',
              power: isPowerOn,
              ...(nextConfig.mode
                ? {
                    mode:
                      String(nextConfig.mode).toUpperCase() === 'FAN'
                        ? 'fan_only'
                        : String(nextConfig.mode).toLowerCase(),
                  }
                : {}),
              ...(nextConfig.fanSpeed ? { fanSpeed: String(nextConfig.fanSpeed).toLowerCase() } : {}),
              ...(nextConfig.targetTemperature !== undefined
                ? { targetTemperature: nextConfig.targetTemperature }
                : {}),
              ...(nextConfig.brightness !== undefined ? { brightness: nextConfig.brightness } : {}),
              ...(nextConfig.position !== undefined ? { position: nextConfig.position } : {}),
              ...(nextConfig.command ? { command: nextConfig.command } : {}),
            });
    }

    const client = this.getOrCreateClient(brokerUrl, pConfig.username, pConfig.password);
    if (pConfig.stateTopic) {
      await this.refreshSubscriptions();
    }

    // Ensure connected before publishing
    if (!client.connected) {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          cleanup();
          reject(new Error(`Timeout menyambung ke MQTT Broker ${brokerUrl}`));
        }, 5000);
        const onConnect = () => {
          clearTimeout(timeout);
          cleanup();
          resolve();
        };
        const onErr = (err: Error) => {
          clearTimeout(timeout);
          cleanup();
          reject(new Error(`Gagal menyambung ke MQTT Broker: ${err.message}`));
        };
        const cleanup = () => {
          client.off('connect', onConnect);
          client.off('error', onErr);
        };
        client.on('connect', onConnect);
        client.on('error', onErr);
      });
    }

    await new Promise<void>((resolve, reject) => {
      client.publish(commandTopic, outgoingMessage, { qos: 1, retain: false }, (err) => {
        if (err) reject(new Error(`Gagal publish ke topik '${commandTopic}': ${err.message}`));
        else resolve();
      });
    });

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
      commandId: command.id || `mqtt-cmd-${Date.now()}`,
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
      managedDevicesCount: Array.from(this.topicDeviceMap.values()).reduce(
        (sum, set) => sum + set.size,
        0
      ),
      activeErrors: this.activeErrors,
      lastError: this.lastError,
      startedAt: this.startedAt,
      metadata: {
        protocol: 'MQTT Pub/Sub (QoS 1)',
        activeBrokerConnections: this.clients.size,
        supportsPowerProxy: true,
      },
    };
  }

  public async healthCheck(): Promise<ProviderHealthCheck> {
    return {
      providerType: this.providerType,
      isHealthy: this.isInitialized,
      message: this.isInitialized
        ? `MQTT Provider siap (${this.clients.size} koneksi broker aktif).`
        : 'MQTT Provider belum diinisialisasi.',
      timestamp: new Date(),
    };
  }
}
