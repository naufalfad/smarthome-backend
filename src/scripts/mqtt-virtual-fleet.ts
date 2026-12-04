import mqtt from 'mqtt';

/**
 * MQTT VIRTUAL DEVICE FLEET SIMULATOR (Production-style MQTT Discovery + Pub/Sub)
 * Connects to your Mosquitto MQTT Broker (e.g. VM VirtualBox at mqtt://127.0.0.1:1883),
 * registers virtual devices via Home Assistant MQTT Auto-Discovery, and responds
 * in real time to command topics!
 *
 * Usage:
 *   npx tsx src/scripts/mqtt-virtual-fleet.ts [brokerUrl] [username] [password]
 * Example:
 *   npx tsx src/scripts/mqtt-virtual-fleet.ts mqtt://127.0.0.1:1883 mqtt_user mqtt_pass
 */
const brokerUrl = process.argv[2] || process.env.MQTT_BROKER_URL || 'mqtt://127.0.0.1:1883';
const username = process.argv[3] || process.env.MQTT_USER || '';
const password = process.argv[4] || process.env.MQTT_PASSWORD || '';

console.log(`🔌 Connecting Virtual MQTT Fleet to ${brokerUrl}...`);

const client = mqtt.connect(brokerUrl, {
  ...(username ? { username } : {}),
  ...(password ? { password } : {}),
  reconnectPeriod: 3000,
});

const devicesState: Record<string, any> = {
  lampu_kamar: { state: 'OFF', power: false, brightness: 80 },
  ac_ruang_tamu: { state: 'OFF', power: false, targetTemperature: 24, temperature: 27.5 },
  smart_plug_ac_jadul: { state: 'OFF', power: false },
  pintu_utama_lock: { state: 'LOCK', lockState: 'LOCKED' },
  sensor_ruang_keluarga: { temperature: 26.8, humidity: 58 },
};

client.on('connect', () => {
  console.log('✅ Connected to MQTT Broker!');

  // Subscribe to command topics
  const commandTopics = [
    'smarthome/lampu_kamar/set',
    'smarthome/ac_ruang_tamu/set',
    'smarthome/smart_plug_ac_jadul/set',
    'smarthome/pintu_utama_lock/set',
  ];
  client.subscribe(commandTopics, { qos: 1 }, () => {
    console.log('📡 Subscribed to command topics:', commandTopics.join(', '));
  });

  // Publish Home Assistant MQTT Auto-Discovery payloads (retained)
  const discoveries = [
    {
      topic: 'homeassistant/light/smarthome_lampu_kamar/config',
      payload: {
        name: 'Lampu Kamar Utama (MQTT)',
        unique_id: 'smarthome_mqtt_lampu_kamar',
        schema: 'json',
        brightness: true,
        brightness_scale: 100,
        command_topic: 'smarthome/lampu_kamar/set',
        state_topic: 'smarthome/lampu_kamar/state',
      },
    },
    {
      topic: 'homeassistant/switch/smarthome_smart_plug_ac_jadul/config',
      payload: {
        name: 'Smart Plug AC Jadul (MQTT)',
        unique_id: 'smarthome_mqtt_smart_plug_ac_jadul',
        command_topic: 'smarthome/smart_plug_ac_jadul/set',
        state_topic: 'smarthome/smart_plug_ac_jadul/state',
        value_template: '{{ value_json.state }}',
        payload_on: '{"state":"ON","power":true}',
        payload_off: '{"state":"OFF","power":false}',
        state_on: 'ON',
        state_off: 'OFF',
      },
    },
    {
      topic: 'homeassistant/lock/smarthome_pintu_utama/config',
      payload: {
        name: 'Smart Lock Pintu Utama (MQTT)',
        unique_id: 'smarthome_mqtt_pintu_utama',
        command_topic: 'smarthome/pintu_utama_lock/set',
        state_topic: 'smarthome/pintu_utama_lock/state',
        value_template: '{{ value_json.lockState }}',
        payload_lock: '{"state":"LOCK","lockState":"LOCKED"}',
        payload_unlock: '{"state":"UNLOCK","lockState":"UNLOCKED"}',
        state_locked: 'LOCKED',
        state_unlocked: 'UNLOCKED',
      },
    },
    {
      topic: 'homeassistant/sensor/smarthome_temp_keluarga/config',
      payload: {
        name: 'Suhu Ruang Keluarga (MQTT)',
        unique_id: 'smarthome_mqtt_temp_keluarga',
        state_topic: 'smarthome/sensor_ruang_keluarga/state',
        unit_of_measurement: '°C',
        device_class: 'temperature',
        value_template: '{{ value_json.temperature }}',
      },
    },
  ];

  for (const d of discoveries) {
    client.publish(d.topic, JSON.stringify(d.payload), { retain: true, qos: 1 });
  }

  // Publish initial states
  client.publish('smarthome/lampu_kamar/state', JSON.stringify(devicesState.lampu_kamar), { retain: true });
  client.publish('smarthome/ac_ruang_tamu/state', JSON.stringify(devicesState.ac_ruang_tamu), { retain: true });
  client.publish('smarthome/smart_plug_ac_jadul/state', JSON.stringify(devicesState.smart_plug_ac_jadul), { retain: true });
  client.publish('smarthome/pintu_utama_lock/state', JSON.stringify(devicesState.pintu_utama_lock), { retain: true });
  client.publish('smarthome/sensor_ruang_keluarga/state', JSON.stringify(devicesState.sensor_ruang_keluarga), { retain: true });

  console.log('🚀 Virtual MQTT Fleet ready! Press Ctrl+C to stop.');
});

client.on('message', (topic, buf) => {
  const raw = buf.toString('utf-8').trim();
  console.log(`📩 [CMD] ${topic} -> ${raw}`);

  let parsed: any = {};
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = { state: raw.toUpperCase() };
  }

  const key = topic.split('/')[1];
  if (!key || !devicesState[key]) return;

  if (key === 'pintu_utama_lock') {
    const isLock =
      String(parsed.lockState || parsed.state).toUpperCase().includes('LOCK') &&
      !String(parsed.lockState || parsed.state).toUpperCase().includes('UNLOCK');
    devicesState[key] = {
      state: isLock ? 'LOCK' : 'UNLOCK',
      lockState: isLock ? 'LOCKED' : 'UNLOCKED',
    };
  } else {
    const nextPower =
      typeof parsed.power === 'boolean'
        ? parsed.power
        : String(parsed.state || '').toUpperCase() === 'ON';
    devicesState[key] = {
      ...devicesState[key],
      ...parsed,
      power: nextPower,
      state: nextPower ? 'ON' : 'OFF',
    };
  }

  const stateTopic = `smarthome/${key}/state`;
  client.publish(stateTopic, JSON.stringify(devicesState[key]), { retain: true, qos: 1 });
  console.log(`📤 [STATE] ${stateTopic} -> ${JSON.stringify(devicesState[key])}`);
});

client.on('error', (err) => {
  console.error('❌ MQTT Error:', err.message);
});
