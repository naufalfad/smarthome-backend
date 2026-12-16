import { Request, Response, NextFunction } from 'express';
import { Readable } from 'stream';
import { prisma } from '../services/db.service.js';
import { DeviceService } from '../services/device.service.js';
import { DeviceManagementService } from '../services/device-management.service.js';
import { HouseService } from '../services/house.service.js';
import { PropertyAccessPolicy } from '../services/property-access-policy.service.js';
import { AppError } from '../middlewares/error.middleware.js';

export async function listFloorPlanDevices(req: Request, res: Response, next: NextFunction) {
  try {
    const floorPlanId = req.params.floorPlanId as string;
    await PropertyAccessPolicy.assertCanAccessFloorPlan(req.user, floorPlanId, { requireActive: true });
    const devices = await DeviceService.listDevicesByFloorPlan(floorPlanId);
    res.json({
      success: true,
      data: devices,
    });
  } catch (err) {
    next(err);
  }
}

export async function createDevice(req: Request, res: Response, next: NextFunction) {
  try {
    const floorPlanId = req.params.floorPlanId as string;
    const plan = await prisma.floorPlan.findUnique({
      where: { id: floorPlanId },
      include: { floor: { select: { houseId: true } } },
    });
    if (!plan || !plan.floor) {
      throw new AppError('Denah lantai tidak ditemukan.', 404);
    }

    if (req.user?.role === 'TECHNICIAN') {
      const isAssigned = await PropertyAccessPolicy.isTechnicianAssigned(
        req.user.technicianProfileId,
        plan.floor.houseId
      );
      if (!isAssigned) {
        throw new AppError(
          'Akses dilarang: Teknisi belum memiliki penugasan aktif pada properti ini.',
          403
        );
      }
    } else if (req.user?.role !== 'SUPER_ADMIN') {
      throw new AppError(
        'Akses dilarang: Hanya Super Admin atau Teknisi bertugas yang dapat menempatkan perangkat baru.',
        403
      );
    }

    // Check package quota if house is linked to a confirmed ServiceOrder
    const quota = await HouseService.getHouseQuota(plan.floor.houseId);
    if (quota.maxDevices !== null && quota.currentDevices >= quota.maxDevices) {
      throw new AppError(
        `Batas kuota perangkat untuk paket layanan ini telah tercapai (maksimal ${quota.maxDevices} perangkat).`,
        400
      );
    }

    const device = await DeviceService.createDevice(floorPlanId, req.body);
    res.status(201).json({
      success: true,
      message: 'Perangkat berhasil ditempatkan pada denah',
      data: device,
    });
  } catch (err) {
    next(err);
  }
}

export async function getDeviceById(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id as string;
    await PropertyAccessPolicy.assertCanAccessDevice(req.user, id, { requireActive: true });
    const device = await DeviceService.getDeviceById(id);
    res.json({
      success: true,
      data: device,
    });
  } catch (err) {
    next(err);
  }
}

export async function updateDevice(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id as string;
    await PropertyAccessPolicy.assertCanEditDevice(req.user, id);
    const updated = await DeviceService.updateDevice(id, req.body);
    res.json({
      success: true,
      message: 'Konfigurasi perangkat berhasil diperbarui',
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

export async function deleteDevice(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id as string;
    await PropertyAccessPolicy.assertCanEditDevice(req.user, id);
    await DeviceService.deleteDevice(id);
    res.json({
      success: true,
      message: 'Perangkat berhasil dihapus dari denah',
    });
  } catch (err) {
    next(err);
  }
}

export async function updateDeviceConfiguration(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id as string;
    await PropertyAccessPolicy.assertCanAccessDevice(req.user, id, { requireActive: true });
    const { configuration, isControlAction } = req.body;
    const updated = await DeviceService.updateDeviceConfiguration(
      id,
      configuration || req.body,
      isControlAction !== undefined ? isControlAction : true
    );
    res.json({
      success: true,
      message: 'Konfigurasi perangkat berhasil diperbarui',
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

export async function updateTelemetry(req: Request, res: Response, next: NextFunction) {
  try {
    if (req.user?.role !== 'SUPER_ADMIN') {
      throw new AppError('Akses dilarang: Hanya Super Admin yang dapat memutakhirkan telemetri langsung.', 403);
    }
    const id = req.params.id as string;
    const { status, configuration } = req.body;
    const updated = await DeviceService.updateTelemetry(id, status, configuration);
    res.json({
      success: true,
      message: 'Status simulasi perangkat diperbarui',
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

// ==========================================
// PHASE 6: STANDARDIZED COMMANDS & PROVIDER LAYER
// ==========================================

export async function executeStandardizedCommand(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id as string;
    await PropertyAccessPolicy.assertCanAccessDevice(req.user, id, { requireActive: true });
    const { commandType, payload, action } = req.body;

    const result = await DeviceManagementService.executeCommand(id, {
      commandType: commandType || action,
      payload: payload || req.body,
      action,
    });

    res.json({
      success: true,
      message: 'Perintah perangkat berhasil dieksekusi melalui provider',
      data: result,
    });
  } catch (err: any) {
    const statusCode = err instanceof AppError ? err.statusCode : 400;
    res.status(statusCode).json({
      success: false,
      message: err.message || 'Gagal mengeksekusi perintah perangkat',
    });
  }
}

export async function getDeviceCommandHistory(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id as string;
    await PropertyAccessPolicy.assertCanAccessDevice(req.user, id, { requireActive: true });
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;
    const history = await DeviceManagementService.getDeviceCommandHistory(id, limit);

    res.json({
      success: true,
      data: history,
    });
  } catch (err) {
    next(err);
  }
}

export async function getDeviceProviderState(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id as string;
    await PropertyAccessPolicy.assertCanAccessDevice(req.user, id, { requireActive: true });
    const state = await DeviceManagementService.getDeviceStateWithProvider(id);

    res.json({
      success: true,
      data: state,
    });
  } catch (err) {
    next(err);
  }
}

export async function listFloorPlanDevicesEnriched(req: Request, res: Response, next: NextFunction) {
  try {
    const floorPlanId = req.params.floorPlanId as string;
    await PropertyAccessPolicy.assertCanAccessFloorPlan(req.user, floorPlanId, { requireActive: true });
    const result = await DeviceManagementService.getFloorPlanDevicesWithProvider(floorPlanId);

    res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

export async function listDeviceProviders(_req: Request, res: Response, next: NextFunction) {
  try {
    const providers = DeviceManagementService.listRegisteredProviders();
    res.json({
      success: true,
      data: providers,
    });
  } catch (err) {
    next(err);
  }
}

export async function testDeviceConnection(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id as string;
    await PropertyAccessPolicy.assertCanEditDevice(req.user, id);
    const { providerType, providerConfig } = req.body || {};
    const result = await DeviceManagementService.testDeviceConnection(id, {
      providerType,
      providerConfig,
    });
    res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

export async function proxyCameraStream(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id as string;
    await PropertyAccessPolicy.assertCanAccessDevice(req.user, id, { requireActive: true });

    const device = await prisma.device.findUnique({ where: { id } });
    if (!device) {
      return res.status(404).json({ success: false, message: 'Perangkat kamera tidak ditemukan.' });
    }

    const pCfg = (device.providerConfig as Record<string, any>) || {};
    if (device.providerType !== 'HOME_ASSISTANT' || !pCfg.baseUrl || !pCfg.accessToken || !pCfg.entityId) {
      return res.status(400).json({
        success: false,
        message: 'Kamera ini belum terhubung ke entity camera.* Home Assistant.',
      });
    }

    const baseUrl = String(pCfg.baseUrl).trim().replace(/\/+$/, '');
    const token = String(pCfg.accessToken).trim();
    const entityId = String(pCfg.entityId).trim();
    const isSnapshot = req.query.mode === 'snapshot';
    const targetUrl = isSnapshot
      ? `${baseUrl}/api/camera_proxy/${encodeURIComponent(entityId)}`
      : `${baseUrl}/api/camera_proxy_stream/${encodeURIComponent(entityId)}`;

    const upstream = await fetch(targetUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!upstream.ok || !upstream.body) {
      return res.status(502).json({
        success: false,
        message: `Home Assistant gagal mengirim stream kamera (HTTP ${upstream.status}).`,
      });
    }

    const contentType = upstream.headers.get('content-type') || (isSnapshot ? 'image/jpeg' : 'multipart/x-mixed-replace; boundary=frame');
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');

    const nodeStream = Readable.fromWeb(upstream.body as any);
    req.on('close', () => {
      nodeStream.destroy();
    });
    nodeStream.pipe(res);
  } catch (err) {
    next(err);
  }
}

async function haWsRequest(baseUrl: string, token: string, commandPayload: Record<string, any>): Promise<any> {
  const wsUrl = baseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:') + '/api/websocket';
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timeout = setTimeout(() => {
      try {
        ws.close();
      } catch { }
      reject(new Error('Home Assistant WebSocket timeout'));
    }, 6000);

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.type === 'auth_required') {
          ws.send(JSON.stringify({ type: 'auth', access_token: token }));
        } else if (msg.type === 'auth_ok') {
          ws.send(JSON.stringify({ id: 1, ...commandPayload }));
        } else if (msg.type === 'auth_invalid') {
          clearTimeout(timeout);
          ws.close();
          reject(new Error('Token Home Assistant tidak valid'));
        } else if (msg.id === 1) {
          clearTimeout(timeout);
          ws.close();
          if (msg.success) resolve(msg.result);
          else reject(new Error(msg.error?.message || 'Home Assistant WS command gagal'));
        }
      } catch (err) {
        clearTimeout(timeout);
        try {
          ws.close();
        } catch { }
        reject(err);
      }
    };

    ws.onerror = () => {
      clearTimeout(timeout);
      reject(new Error('Gagal terhubung ke WebSocket Home Assistant'));
    };
  });
}

function parseTimestampFromMediaName(name: string, fallbackIso: string): string {
  // Match YYYYMMDD_HHMMSS or YYYY-MM-DD_HH-MM-SS
  const m = name.match(/(\d{4})[-_]?(\d{2})[-_]?(\d{2})[-_T]?(\d{2})[-_:]?(\d{2})[-_:]?(\d{2})/);
  if (m) {
    const [, y, mo, d, h, mi, s] = m;
    const dt = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}`);
    if (!Number.isNaN(dt.getTime())) return dt.toISOString();
  }
  const dOnly = name.match(/(\d{4})[-_]?(\d{2})[-_]?(\d{2})/);
  if (dOnly) {
    const [, y, mo, d] = dOnly;
    const dt = new Date(`${y}-${mo}-${d}T12:00:00`);
    if (!Number.isNaN(dt.getTime())) return dt.toISOString();
  }
  return fallbackIso;
}

export async function getCameraRecordings(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id as string;
    await PropertyAccessPolicy.assertCanAccessDevice(req.user, id, { requireActive: true });

    const device = await prisma.device.findUnique({ where: { id } });
    if (!device) {
      return res.status(404).json({ success: false, message: 'Perangkat kamera tidak ditemukan.' });
    }

    const dateStr =
      typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
        ? req.query.date
        : new Date().toISOString().slice(0, 10);
    const startTimeStr =
      typeof req.query.startTime === 'string' && /^\d{2}:\d{2}$/.test(req.query.startTime)
        ? req.query.startTime
        : '00:00';
    const endTimeStr =
      typeof req.query.endTime === 'string' && /^\d{2}:\d{2}$/.test(req.query.endTime)
        ? req.query.endTime
        : '23:59';

    const startDate = new Date(`${dateStr}T${startTimeStr}:00`);
    const endDate = new Date(`${dateStr}T${endTimeStr}:59.999`);

    const pCfg = (device.providerConfig as Record<string, any>) || {};
    const items: Array<{
      id: string;
      timestamp: string;
      title: string;
      eventType: 'MOTION' | 'RECORDING' | 'SNAPSHOT';
      source: 'HOME_ASSISTANT' | 'SIMULATOR';
      previewUrl?: string;
      videoUrl?: string;
      durationSeconds?: number;
    }> = [];

    if (device.providerType === 'HOME_ASSISTANT' && pCfg.baseUrl && pCfg.accessToken && pCfg.entityId) {
      const baseUrl = String(pCfg.baseUrl).trim().replace(/\/+$/, '');
      const token = String(pCfg.accessToken).trim();
      const entityId = String(pCfg.entityId).trim();

      // 1. Browse Home Assistant /media/ folder (Media Source) for recorded .mp4/.webm/.mkv files
      try {
        const rootMedia = await haWsRequest(baseUrl, token, {
          type: 'media_source/browse_media',
          media_content_id: 'media-source://media_source/local/.',
        });
        const candidates: any[] = [];
        const topChildren: any[] = Array.isArray(rootMedia?.children) ? rootMedia.children : [];
        for (const child of topChildren) {
          if (child.can_expand && !child.can_play) {
            try {
              const sub = await haWsRequest(baseUrl, token, {
                type: 'media_source/browse_media',
                media_content_id: child.media_content_id,
              });
              if (Array.isArray(sub?.children)) {
                candidates.push(...sub.children);
              }
            } catch { }
          } else {
            candidates.push(child);
          }
        }

        const videoFiles = candidates.filter((c) => {
          const idStr = String(c.media_content_id || c.title || '').toLowerCase();
          return c.can_play && (idStr.endsWith('.mp4') || idStr.endsWith('.webm') || idStr.endsWith('.mkv') || String(c.media_content_type || '').startsWith('video/'));
        });

        videoFiles.forEach((file, idx) => {
          const title = String(file.title || `Rekaman ${idx + 1}`);
          const tsIso = parseTimestampFromMediaName(title, `${dateStr}T12:00:00.000Z`);
          const tsMs = new Date(tsIso).getTime();
          const hasDateInName = /\d{4}[-_]?\d{2}[-_]?\d{2}/.test(title);
          // Include if timestamp falls in selected date+time range, OR if filename has no date pattern
          if (!hasDateInName || (tsMs >= startDate.getTime() && tsMs <= endDate.getTime())) {
            items.push({
              id: `ha-media-${idx}`,
              timestamp: tsIso,
              title,
              eventType: 'RECORDING',
              source: 'HOME_ASSISTANT',
              videoUrl: `/devices/${device.id}/camera-recording-video?mediaContentId=${encodeURIComponent(file.media_content_id)}`,
            });
          }
        });
      } catch {
        // Media Source optional
      }
    } else if (device.providerType === 'VIRTUAL' || !device.providerType) {
      // Realistic simulator timeline entries for testing date + time filter UI
      const simEvents = [
        {
          id: `sim-${dateStr}-1`,
          timestamp: `${dateStr}T07:15:20`,
          title: 'Gerakan Terdeteksi di Area Kamera',
          eventType: 'MOTION' as const,
          durationSeconds: 24,
        },
        {
          id: `sim-${dateStr}-2`,
          timestamp: `${dateStr}T12:40:05`,
          title: 'Rekaman Terjadwal (Siang)',
          eventType: 'RECORDING' as const,
          durationSeconds: 60,
        },
        {
          id: `sim-${dateStr}-3`,
          timestamp: `${dateStr}T18:22:45`,
          title: 'Mode Night Vision IR Aktif Otomatis',
          eventType: 'SNAPSHOT' as const,
          durationSeconds: 15,
        },
      ];
      for (const ev of simEvents) {
        const ms = new Date(ev.timestamp).getTime();
        if (ms >= startDate.getTime() && ms <= endDate.getTime()) {
          items.push({ ...ev, timestamp: new Date(ev.timestamp).toISOString(), source: 'SIMULATOR' });
        }
      }
    }

    res.json({
      success: true,
      data: {
        date: dateStr,
        startTime: startTimeStr,
        endTime: endTimeStr,
        providerType: device.providerType || 'VIRTUAL',
        storageMode: (device.configuration as any)?.storageMode || 'SD_CARD',
        recordings: items,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function proxyCameraRecordingVideo(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id as string;
    await PropertyAccessPolicy.assertCanAccessDevice(req.user, id, { requireActive: true });

    const mediaContentId = typeof req.query.mediaContentId === 'string' ? req.query.mediaContentId.trim() : '';
    if (!mediaContentId.startsWith('media-source://')) {
      return res.status(400).json({ success: false, message: 'mediaContentId tidak valid.' });
    }

    const device = await prisma.device.findUnique({ where: { id } });
    const pCfg = (device?.providerConfig as Record<string, any>) || {};
    if (!device || device.providerType !== 'HOME_ASSISTANT' || !pCfg.baseUrl || !pCfg.accessToken) {
      return res.status(400).json({ success: false, message: 'Perangkat tidak terhubung ke Home Assistant.' });
    }

    const baseUrl = String(pCfg.baseUrl).trim().replace(/\/+$/, '');
    const token = String(pCfg.accessToken).trim();

    const resolved = await haWsRequest(baseUrl, token, {
      type: 'media_source/resolve_media',
      media_content_id: mediaContentId,
    });

    const relUrl = String(resolved?.url || '');
    if (!relUrl) {
      return res.status(404).json({ success: false, message: 'URL file rekaman tidak ditemukan di Home Assistant.' });
    }

    const fullUrl = relUrl.startsWith('http') ? relUrl : `${baseUrl}${relUrl.startsWith('/') ? relUrl : `/${relUrl}`}`;
    const rangeHeader = req.headers.range;
    const upstream = await fetch(fullUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        ...(rangeHeader ? { Range: rangeHeader } : {}),
      },
    });

    if (!upstream.ok || !upstream.body) {
      return res.status(502).json({ success: false, message: `Gagal memutar file rekaman (HTTP ${upstream.status}).` });
    }

    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || resolved.mime_type || 'video/mp4');
    const contentLength = upstream.headers.get('content-length');
    const contentRange = upstream.headers.get('content-range');
    const acceptRanges = upstream.headers.get('accept-ranges');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    if (contentRange) res.setHeader('Content-Range', contentRange);
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);

    const nodeStream = Readable.fromWeb(upstream.body as any);
    req.on('close', () => nodeStream.destroy());
    nodeStream.pipe(res);
  } catch (err) {
    next(err);
  }
}
