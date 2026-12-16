import dotenv from 'dotenv';
dotenv.config();
import { PrismaClient } from '@prisma/client';
import fs from 'fs';
import path from 'path';

const prisma = new PrismaClient();

export const DOOR_CATALOG_ITEMS = [
  {
    id: 'catalog-door-single-swing',
    name: 'Pintu Utama / Single Door',
    category: 'DOOR',
    slug: 'door-single-swing',
    defaultWidth: 90,
    defaultHeight: 90,
    description: 'Pintu kayu ayun tunggal dengan kusen dan radius bukaan 90 derajat standar arsitektur',
    placementTarget: 'WALL',
    defaultElevation: 0.0,
    dimensionLength: 0.15,
    dimensionWidth: 0.9,
    dimensionHeight: 2.1,
    svgContent: `<svg viewBox="0 0 90 90" xmlns="http://www.w3.org/2000/svg">
  <!-- Kusen Kiri -->
  <rect x="0" y="0" width="8" height="16" rx="1.5" fill="#475569" stroke="#1E293B" stroke-width="1.5"/>
  <!-- Kusen Kanan -->
  <rect x="82" y="0" width="8" height="16" rx="1.5" fill="#475569" stroke="#1E293B" stroke-width="1.5"/>
  <!-- Bukaan Busur 90 Derajat (Swing Arc) -->
  <path d="M 82 8 A 74 74 0 0 1 8 82" fill="rgba(139, 92, 246, 0.08)" stroke="#8B5CF6" stroke-width="1.8" stroke-dasharray="4 3"/>
  <!-- Daun Pintu Tebal Terbuka (Door Leaf) -->
  <rect x="2" y="8" width="6" height="76" rx="2" fill="#B45309" stroke="#78350F" stroke-width="1.8"/>
  <!-- Engsel Titik Putar (Pivot Hinge) -->
  <circle cx="5" cy="8" r="3.5" fill="#F59E0B" stroke="#78350F" stroke-width="1"/>
  <!-- Gagang / Smart Lock Indicator -->
  <rect x="1" y="68" width="8" height="10" rx="2" fill="#0F172A" stroke="#38BDF8" stroke-width="1"/>
  <circle cx="5" cy="73" r="1.5" fill="#38BDF8"/>
</svg>`,
  },
  {
    id: 'catalog-door-interior',
    name: 'Pintu Kamar (Interior Door)',
    category: 'DOOR',
    slug: 'door-interior',
    defaultWidth: 80,
    defaultHeight: 80,
    description: 'Pintu kayu kamar tidur dan ruangan interior dengan ayunan 90 derajat',
    placementTarget: 'WALL',
    defaultElevation: 0.0,
    dimensionLength: 0.15,
    dimensionWidth: 0.8,
    dimensionHeight: 2.1,
    svgContent: `<svg viewBox="0 0 80 80" xmlns="http://www.w3.org/2000/svg">
  <!-- Kusen Kiri -->
  <rect x="0" y="0" width="8" height="14" rx="1.5" fill="#475569" stroke="#1E293B" stroke-width="1.5"/>
  <!-- Kusen Kanan -->
  <rect x="72" y="0" width="8" height="14" rx="1.5" fill="#475569" stroke="#1E293B" stroke-width="1.5"/>
  <!-- Bukaan Busur 90 Derajat (Swing Arc) -->
  <path d="M 72 7 A 65 65 0 0 1 7 72" fill="rgba(59, 130, 246, 0.08)" stroke="#3B82F6" stroke-width="1.8" stroke-dasharray="3.5 2.5"/>
  <!-- Daun Pintu Tebal Terbuka (Door Leaf) -->
  <rect x="2" y="7" width="5.5" height="66" rx="1.5" fill="#D97706" stroke="#92400E" stroke-width="1.8"/>
  <!-- Engsel Titik Putar (Pivot Hinge) -->
  <circle cx="4.75" cy="7" r="3" fill="#F59E0B" stroke="#92400E" stroke-width="1"/>
  <!-- Handle Pin -->
  <rect x="1" y="58" width="7.5" height="8" rx="1.5" fill="#1E293B"/>
</svg>`,
  },
  {
    id: 'catalog-door-sliding',
    name: 'Pintu Geser Kaca (Sliding Door)',
    category: 'DOOR',
    slug: 'door-sliding',
    defaultWidth: 150,
    defaultHeight: 30,
    description: 'Pintu geser kaca ganda aluminium untuk teras, balkon, atau taman belakang',
    placementTarget: 'WALL',
    defaultElevation: 0.0,
    dimensionLength: 0.15,
    dimensionWidth: 1.5,
    dimensionHeight: 2.1,
    svgContent: `<svg viewBox="0 0 150 30" xmlns="http://www.w3.org/2000/svg">
  <!-- Frame Luar -->
  <rect x="2" y="2" width="146" height="26" rx="3" fill="#334155" stroke="#0F172A" stroke-width="2"/>
  <!-- Panel Kaca Tetap (Fixed Panel) -->
  <rect x="6" y="6" width="70" height="8" rx="1.5" fill="#BAE6FD" stroke="#0284C7" stroke-width="1.5"/>
  <!-- Panel Kaca Geser (Sliding Panel) -->
  <rect x="74" y="16" width="70" height="8" rx="1.5" fill="#38BDF8" stroke="#0284C7" stroke-width="1.5"/>
  <!-- Panah Arah Geser -->
  <path d="M 105 20 L 115 20 M 111 17 L 115 20 L 111 23" stroke="#0F172A" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`,
  },
  {
    id: 'catalog-window-standard',
    name: 'Jendela Dinding (Wall Window)',
    category: 'WINDOW',
    slug: 'window-standard',
    defaultWidth: 120,
    defaultHeight: 25,
    description: 'Jendela kaca ganda dengan kusen aluminium minimalis modern',
    placementTarget: 'WALL',
    defaultElevation: 0.9,
    dimensionLength: 0.15,
    dimensionWidth: 1.2,
    dimensionHeight: 1.3,
    svgContent: `<svg viewBox="0 0 120 25" xmlns="http://www.w3.org/2000/svg">
  <!-- Kusen Dinding Luar -->
  <rect x="2" y="2" width="116" height="21" rx="3" fill="#475569" stroke="#1E293B" stroke-width="2"/>
  <!-- Panel Kaca 1 -->
  <rect x="6" y="6" width="51" height="13" rx="1" fill="#E0F2FE" stroke="#0284C7" stroke-width="1.5"/>
  <!-- Panel Kaca 2 -->
  <rect x="63" y="6" width="51" height="13" rx="1" fill="#E0F2FE" stroke="#0284C7" stroke-width="1.5"/>
  <!-- Aksen Kilau Kaca -->
  <line x1="12" y1="16" x2="22" y2="9" stroke="#38BDF8" stroke-width="1.5" stroke-linecap="round"/>
  <line x1="69" y1="16" x2="79" y2="9" stroke="#38BDF8" stroke-width="1.5" stroke-linecap="round"/>
</svg>`,
  },
  {
    id: 'catalog-window-panoramic-3',
    name: 'Jendela Kaca Besar 3 Panel (Panoramic)',
    category: 'WINDOW',
    slug: 'window-panoramic-3',
    defaultWidth: 220,
    defaultHeight: 25,
    description: 'Jendela panorama ekstra lebar 3 panel kaca untuk ruang keluarga atau ruang makan modern.',
    placementTarget: 'WALL',
    defaultElevation: 0.7,
    dimensionLength: 0.15,
    dimensionWidth: 2.2,
    dimensionHeight: 1.5,
    svgContent: `<svg viewBox="0 0 220 25" xmlns="http://www.w3.org/2000/svg">
  <rect x="2" y="2" width="216" height="21" rx="3" fill="#1E293B" stroke="#0F172A" stroke-width="2"/>
  <rect x="6" y="6" width="66" height="13" rx="1" fill="#BAE6FD" stroke="#0284C7" stroke-width="1.5"/>
  <rect x="77" y="6" width="66" height="13" rx="1" fill="#E0F2FE" stroke="#0284C7" stroke-width="1.5"/>
  <rect x="148" y="6" width="66" height="13" rx="1" fill="#BAE6FD" stroke="#0284C7" stroke-width="1.5"/>
  <line x1="16" y1="16" x2="28" y2="9" stroke="#38BDF8" stroke-width="1.5" stroke-linecap="round"/>
  <line x1="88" y1="16" x2="100" y2="9" stroke="#38BDF8" stroke-width="1.5" stroke-linecap="round"/>
  <line x1="158" y1="16" x2="170" y2="9" stroke="#38BDF8" stroke-width="1.5" stroke-linecap="round"/>
</svg>`,
  },
  {
    id: 'catalog-window-floor-to-ceiling',
    name: 'Jendela Penuh Lantai-ke-Plafon (Curtain Wall)',
    category: 'WINDOW',
    slug: 'window-floor-to-ceiling',
    defaultWidth: 240,
    defaultHeight: 26,
    description: 'Dinding kaca penuh setinggi ruangan dengan 4 panel bingkai hitam elegan untuk pencahayaan maksimal.',
    placementTarget: 'WALL',
    defaultElevation: 0.15,
    dimensionLength: 0.16,
    dimensionWidth: 2.4,
    dimensionHeight: 2.4,
    svgContent: `<svg viewBox="0 0 240 26" xmlns="http://www.w3.org/2000/svg">
  <rect x="2" y="2" width="236" height="22" rx="2" fill="#0F172A" stroke="#020617" stroke-width="2"/>
  <rect x="6" y="6" width="53" height="14" rx="1" fill="#7DD3FC" stroke="#0369A1" stroke-width="1.2"/>
  <rect x="64" y="6" width="53" height="14" rx="1" fill="#BAE6FD" stroke="#0369A1" stroke-width="1.2"/>
  <rect x="122" y="6" width="53" height="14" rx="1" fill="#BAE6FD" stroke="#0369A1" stroke-width="1.2"/>
  <rect x="180" y="6" width="54" height="14" rx="1" fill="#7DD3FC" stroke="#0369A1" stroke-width="1.2"/>
</svg>`,
  },
  {
    id: 'catalog-window-bay-luxury',
    name: 'Jendela Besar Minimalis 2 Panel (Luxury Wide)',
    category: 'WINDOW',
    slug: 'window-bay-luxury',
    defaultWidth: 180,
    defaultHeight: 25,
    description: 'Jendela kaca lebar 2 daun dengan kusen aluminium hitam doff untuk kamar utama atau teras.',
    placementTarget: 'WALL',
    defaultElevation: 0.65,
    dimensionLength: 0.15,
    dimensionWidth: 1.8,
    dimensionHeight: 1.6,
    svgContent: `<svg viewBox="0 0 180 25" xmlns="http://www.w3.org/2000/svg">
  <rect x="2" y="2" width="176" height="21" rx="3" fill="#334155" stroke="#0F172A" stroke-width="2"/>
  <rect x="6" y="6" width="81" height="13" rx="1" fill="#E0F2FE" stroke="#0284C7" stroke-width="1.5"/>
  <rect x="93" y="6" width="81" height="13" rx="1" fill="#E0F2FE" stroke="#0284C7" stroke-width="1.5"/>
  <line x1="18" y1="16" x2="32" y2="9" stroke="#38BDF8" stroke-width="1.5" stroke-linecap="round"/>
  <line x1="105" y1="16" x2="119" y2="9" stroke="#38BDF8" stroke-width="1.5" stroke-linecap="round"/>
</svg>`,
  },
  {
    id: 'catalog-window-tall-studio',
    name: 'Jendela Tinggi Vertikal (Tall Picture Window)',
    category: 'WINDOW',
    slug: 'window-tall-studio',
    defaultWidth: 140,
    defaultHeight: 25,
    description: 'Jendela kaca tinggi modern dengan bingkai ramping untuk lorong, tangga, atau sudut baca.',
    placementTarget: 'WALL',
    defaultElevation: 0.5,
    dimensionLength: 0.15,
    dimensionWidth: 1.4,
    dimensionHeight: 1.9,
    svgContent: `<svg viewBox="0 0 140 25" xmlns="http://www.w3.org/2000/svg">
  <rect x="2" y="2" width="136" height="21" rx="3" fill="#334155" stroke="#1E293B" stroke-width="2"/>
  <rect x="7" y="6" width="126" height="13" rx="1.5" fill="#E0F2FE" stroke="#0284C7" stroke-width="1.5"/>
  <line x1="20" y1="16" x2="36" y2="9" stroke="#38BDF8" stroke-width="1.8" stroke-linecap="round"/>
</svg>`,
  },
];

async function main() {
  console.log('🚪 Seeding Door & Window Catalog Items...');

  const assetsDir = path.join(process.cwd(), 'assets', 'catalog');
  if (!fs.existsSync(assetsDir)) {
    fs.mkdirSync(assetsDir, { recursive: true });
  }

  for (const item of DOOR_CATALOG_ITEMS) {
    const filePath = path.join(assetsDir, `${item.slug}.svg`);
    fs.writeFileSync(filePath, item.svgContent, 'utf-8');

    const relativeAssetPath = `assets/catalog/${item.slug}.svg`;

    const res = await prisma.objectCatalogItem.upsert({
      where: { id: item.id },
      update: {
        name: item.name,
        category: item.category,
        assetPath: relativeAssetPath,
        svgContent: item.svgContent,
        defaultWidth: item.defaultWidth,
        defaultHeight: item.defaultHeight,
        description: item.description,
        isActive: true,
        placementTarget: item.placementTarget,
        defaultElevation: item.defaultElevation,
        dimensionLength: item.dimensionLength,
        dimensionWidth: item.dimensionWidth,
        dimensionHeight: item.dimensionHeight,
      },
      create: {
        id: item.id,
        name: item.name,
        category: item.category,
        assetPath: relativeAssetPath,
        svgContent: item.svgContent,
        defaultWidth: item.defaultWidth,
        defaultHeight: item.defaultHeight,
        description: item.description,
        isActive: true,
        placementTarget: item.placementTarget,
        defaultElevation: item.defaultElevation,
        dimensionLength: item.dimensionLength,
        dimensionWidth: item.dimensionWidth,
        dimensionHeight: item.dimensionHeight,
      },
    });
    console.log(`  ✅ [${res.category}] ${res.name} (ID: ${res.id})`);
  }

  console.log('✨ Doors and Windows seeded successfully!');
}

main()
  .catch((e) => {
    console.error('❌ Error seeding doors:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
