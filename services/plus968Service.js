// services/plus968Service.js
// Misfar - Plus968 Destination Import Service
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { getClient, pool } = require('../config/db');
const SOURCE = 'Plus968';
// Validate text fields
function field(value, label, max, required = false) {
 if (value == null || value === '') {
   if (required) {
     throw new Error(`${label} is required`);
   }
   return null;
 }
 if (typeof value !== 'string') {
   throw new Error(`${label} must be text`);
 }
 const text = value.trim();
 if (!text) {
   if (required) {
     throw new Error(`${label} is required`);
   }
   return null;
 }
 if (max && text.length > max) {
   throw new Error(`${label} is too long`);
 }
 return text;
}
// Prepare destination data
function prepare(item) {
 const name = field(item.name, 'name', 150, true);
 const sourceUrl = new URL(
   field(item.source_url, 'source_url', null, true)
 );
 if (
   sourceUrl.protocol !== 'https:' ||
   !['plus968.com', 'www.plus968.com']
     .includes(sourceUrl.hostname)
 ) {
   throw new Error(`Invalid source URL: ${name}`);
 }
 const photos = item.photos ?? [];
 if (!Array.isArray(photos)) {
   throw new Error(`Invalid photos: ${name}`);
 }
 for (const photo of photos) {
   if (
     typeof photo !== 'string' ||
     photo.length > 500 ||
     !/^\/uploads\/destinations\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(jpg|jpeg|png|webp)$/i.test(photo)
   ) {
     throw new Error(`Invalid local photo path: ${name}`);
   }
 }
 return {
   name,
   name_ar: field(item.name_ar, 'name_ar', 150),
   area: field(item.area, 'area', 100, true),
   area_ar: field(item.area_ar, 'area_ar', 100),
   region: field(item.region, 'region', 100, true),
   region_ar: field(item.region_ar, 'region_ar', 100),
   category: field(item.category, 'category', 50, true),
   overview: field(item.overview, 'overview'),
   overview_ar: field(item.overview_ar, 'overview_ar'),
   source_url: sourceUrl.href,
   source_key: field(
     item.source_key,
     'source_key',
     500,
     true
   ),
   photos: [...new Set(photos)]
 };
}
// Import destinations
async function importDestinations(file, apply = false) {
 const raw = JSON.parse(
   fs.readFileSync(path.resolve(file), 'utf8')
 );
 if (!Array.isArray(raw)) {
   throw new Error('JSON must contain an array');
 }
 const items = raw.map(prepare);
 const client = await getClient();
 let added = 0;
 let skipped = 0;
 try {
   await client.query('BEGIN');
   // Prevent simultaneous imports
   await client.query(
     'SELECT pg_advisory_xact_lock(9682026)'
   );
   for (const d of items) {
     const names = [d.name, d.name_ar]
       .filter(Boolean)
       .map(n => n.toLowerCase());
     // Check existing destinations
     const existing = await client.query(`
       SELECT id
       FROM destinations
       WHERE
         (source_name = $1 AND source_key = $2)
         OR lower(btrim(name)) = ANY($3::text[])
         OR lower(btrim(name_ar)) = ANY($3::text[])
       LIMIT 1
     `, [
       SOURCE,
       d.source_key,
       names
     ]);
     if (existing.rows.length) {
       skipped++;
       console.log('[SKIP]', d.name);
       continue;
     }
     // Insert new destination
     const result = await client.query(`
       INSERT INTO destinations (
         name,
         name_ar,
         area,
         area_ar,
         region,
         region_ar,
         category,
         overview,
         overview_ar,
         source_name,
         source_url,
         source_key
       )
       VALUES (
         $1,$2,$3,$4,$5,$6,
         $7,$8,$9,$10,$11,$12
       )
       RETURNING id
     `, [
       d.name,
       d.name_ar,
       d.area,
       d.area_ar,
       d.region,
       d.region_ar,
       d.category,
       d.overview,
       d.overview_ar,
       SOURCE,
       d.source_url,
       d.source_key
     ]);
     // Insert destination photos
     for (let i = 0; i < d.photos.length; i++) {
       await client.query(`
         INSERT INTO destination_photos (
           destination_id,
           photo_url,
           is_primary
         )
         VALUES ($1,$2,$3)
       `, [
         result.rows[0].id,
         d.photos[i],
         i === 0
       ]);
     }
     added++;
     console.log('[NEW]', d.name);
   }
   // Save only when explicitly requested
   await client.query(
     apply ? 'COMMIT' : 'ROLLBACK'
   );
   console.log(
     apply
       ? '[OK] Import saved'
       : '[DRY RUN] No changes saved'
   );
   console.log(
     'New:', added,
     '| Skipped:', skipped
   );
 } catch (err) {
   try {
     await client.query('ROLLBACK');
   } catch (rollbackErr) {
     console.error(
       '[ROLLBACK ERROR]',
       rollbackErr.message
     );
   }
   throw err;
 } finally {
   client.release();
 }
}
// Run from terminal
if (require.main === module) {
 (async () => {
   try {
     const file = process.argv[2];
     if (!file || file.startsWith('--')) {
       throw new Error(
         'Provide a JSON file path'
       );
     }
     await importDestinations(
       file,
       process.argv.includes('--apply')
     );
   } catch (err) {
     console.error('[ERROR]', err.message);
     process.exitCode = 1;
   } finally {
     await pool.end();
   }
 })();
}
module.exports = {
 importDestinations
};