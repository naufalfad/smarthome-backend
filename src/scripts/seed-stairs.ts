import dotenv from 'dotenv';
dotenv.config();
import { PrismaClient } from '@prisma/client';
import fs from 'fs';
import path from 'path';

const prisma = new PrismaClient();

export const STAIR_CATALOG_ITEMS = [
  {
    id: 'catalog-stair-straight',
    name: 'Tangga Lurus (Straight Staircase)',
    category: 'GENERAL',
    slug: 'stair-straight',
    defaultWidth: 60,
    defaultHeight: 160,
    description: 'Tangga lurus arsitektur dengan 12 anak tangga dan pegangan tangan untuk menghubungkan antar lantai',
    placementTarget: 'FLOOR',
    defaultElevation: 0.0,
    dimensionLength: 3.2,
    dimensionWidth: 1.2,
    dimensionHeight: 3.0,
    svgContent: `<svg viewBox="0 0 60 160" xmlns="http://www.w3.org/2000/svg">
  <rect x="2" y="2" width="56" height="156" rx="3" fill="#F8FAFC" stroke="#334155" stroke-width="2"/>
  <line x1="2" y1="16" x2="58" y2="16" stroke="#64748B" stroke-width="1.2"/>
  <line x1="2" y1="29" x2="58" y2="29" stroke="#64748B" stroke-width="1.2"/>
  <line x1="2" y1="42" x2="58" y2="42" stroke="#64748B" stroke-width="1.2"/>
  <line x1="2" y1="55" x2="58" y2="55" stroke="#64748B" stroke-width="1.2"/>
  <line x1="2" y1="68" x2="58" y2="68" stroke="#64748B" stroke-width="1.2"/>
  <line x1="2" y1="81" x2="58" y2="81" stroke="#64748B" stroke-width="1.2"/>
  <line x1="2" y1="94" x2="58" y2="94" stroke="#64748B" stroke-width="1.2"/>
  <line x1="2" y1="107" x2="58" y2="107" stroke="#64748B" stroke-width="1.2"/>
  <line x1="2" y1="120" x2="58" y2="120" stroke="#64748B" stroke-width="1.2"/>
  <line x1="2" y1="133" x2="58" y2="133" stroke="#64748B" stroke-width="1.2"/>
  <line x1="2" y1="146" x2="58" y2="146" stroke="#64748B" stroke-width="1.2"/>
  <!-- Handrails -->
  <line x1="6" y1="4" x2="6" y2="156" stroke="#B45309" stroke-width="2.5"/>
  <line x1="54" y1="4" x2="54" y2="156" stroke="#B45309" stroke-width="2.5"/>
  <!-- Direction Arrow UP -->
  <path d="M 30 142 L 30 20 M 22 30 L 30 18 L 38 30" fill="none" stroke="#4F46E5" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="30" y="154" text-anchor="middle" font-size="8" font-weight="bold" fill="#4F46E5">UP</text>
</svg>`,
  },
  {
    id: 'catalog-stair-l-shape',
    name: 'Tangga L-Shape (L-Shaped Staircase)',
    category: 'GENERAL',
    slug: 'stair-l-shape',
    defaultWidth: 110,
    defaultHeight: 130,
    description: 'Tangga belok huruf L dengan bordes tengah dan pegangan tangan untuk rumah bertingkat',
    placementTarget: 'FLOOR',
    defaultElevation: 0.0,
    dimensionLength: 2.6,
    dimensionWidth: 2.2,
    dimensionHeight: 3.0,
    svgContent: `<svg viewBox="0 0 110 130" xmlns="http://www.w3.org/2000/svg">
  <!-- Upper run + Landing -->
  <path d="M 2 2 L 108 2 L 108 52 L 52 52 L 52 128 L 2 128 Z" fill="#F8FAFC" stroke="#334155" stroke-width="2"/>
  <!-- Lower treads -->
  <line x1="2" y1="65" x2="52" y2="65" stroke="#64748B" stroke-width="1.2"/>
  <line x1="2" y1="78" x2="52" y2="78" stroke="#64748B" stroke-width="1.2"/>
  <line x1="2" y1="91" x2="52" y2="91" stroke="#64748B" stroke-width="1.2"/>
  <line x1="2" y1="104" x2="52" y2="104" stroke="#64748B" stroke-width="1.2"/>
  <line x1="2" y1="117" x2="52" y2="117" stroke="#64748B" stroke-width="1.2"/>
  <!-- Upper treads -->
  <line x1="52" y1="2" x2="52" y2="52" stroke="#64748B" stroke-width="1.2"/>
  <line x1="65" y1="2" x2="65" y2="52" stroke="#64748B" stroke-width="1.2"/>
  <line x1="78" y1="2" x2="78" y2="52" stroke="#64748B" stroke-width="1.2"/>
  <line x1="91" y1="2" x2="91" y2="52" stroke="#64748B" stroke-width="1.2"/>
  <!-- Direction Arrow -->
  <path d="M 27 118 L 27 27 L 98 27 M 89 20 L 100 27 L 89 34" fill="none" stroke="#4F46E5" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`,
  },
];

async function main() {
  console.log('🪜 Seeding Staircase Catalog Items...');
  const assetsDir = path.join(process.cwd(), 'assets', 'catalog');
  if (!fs.existsSync(assetsDir)) {
    fs.mkdirSync(assetsDir, { recursive: true });
  }

  for (const item of STAIR_CATALOG_ITEMS) {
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
  console.log('✨ Staircases seeded successfully!');
}

main()
  .catch((e) => {
    console.error('❌ Error seeding stairs:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
