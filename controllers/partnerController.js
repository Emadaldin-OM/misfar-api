// controllers/partnerController.js – "Partner with Misfar" requests.
// The table is created automatically on first use (CREATE TABLE IF NOT EXISTS), so no manual migration is needed.
const { query } = require('../config/db');

const TYPES = ['gov', 'edu', 'hotel', 'rest', 'creator', 'talent', 'jobs'];
const STATUSES = ['new', 'contacted', 'closed'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

let ready = null;
const ensureTable = () => {
  if (!ready) {
    ready = query(`
      CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE TABLE IF NOT EXISTS partner_requests (
        id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id      UUID REFERENCES users(id) ON DELETE SET NULL,
        type         VARCHAR(20)  NOT NULL,
        name         VARCHAR(120) NOT NULL,
        organization VARCHAR(160),
        email        VARCHAR(255) NOT NULL,
        phone        VARCHAR(40),
        message      TEXT         NOT NULL,
        status       VARCHAR(20)  NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','closed')),
        created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_partner_requests_status ON partner_requests(status, created_at DESC);
    `).catch((e) => { ready = null; throw e; });
  }
  return ready;
};

// small in-memory limiter: max 5 requests per hour per visitor (the global API limiter still applies too)
const hits = new Map();
const tooMany = (req) => {
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || 'unknown';
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 3600 * 1000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < 3600 * 1000)) hits.delete(k);
  return list.length > 5;
};

// ── POST /api/partner-requests  (public; logged-in users are linked automatically) ──
exports.create = async (req, res, next) => {
  try {
    const b = req.body || {};
    if (b.website) return res.status(201).json({ success: true, data: {} });   // honeypot: bots fill hidden fields
    if (tooMany(req)) return res.status(429).json({ success: false, message: 'Too many requests. Please try again later.' });

    const type = String(b.type || '');
    const name = String(b.name || '').trim();
    const organization = String(b.organization || '').trim();
    const email = String(b.email || '').trim();
    const phone = String(b.phone || '').trim();
    const message = String(b.message || '').trim();

    const errors = [];
    if (!TYPES.includes(type)) errors.push({ field: 'type', msg: 'Invalid partner type.' });
    if (name.length < 2 || name.length > 120) errors.push({ field: 'name', msg: 'Please enter your name.' });
    if (!EMAIL_RE.test(email) || email.length > 255) errors.push({ field: 'email', msg: 'Please enter a valid email.' });
    if (organization.length > 160) errors.push({ field: 'organization', msg: 'Organisation name is too long.' });
    if (phone.length > 40) errors.push({ field: 'phone', msg: 'Phone number is too long.' });
    if (message.length < 10 || message.length > 2000) errors.push({ field: 'message', msg: 'Message must be 10 to 2000 characters.' });
    if (errors.length) return res.status(400).json({ success: false, message: errors[0].msg, errors });

    await ensureTable();
    const r = await query(
      `INSERT INTO partner_requests (user_id, type, name, organization, email, phone, message)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, created_at`,
      [req.user ? req.user.id : null, type, name, organization || null, email, phone || null, message]
    );
    res.status(201).json({ success: true, data: r.rows[0] });
  } catch (err) { next(err); }
};

// ── GET /api/admin-biz/partner-requests?status=new ──
exports.adminList = async (req, res, next) => {
  try {
    await ensureTable();
    const status = STATUSES.includes(req.query.status) ? req.query.status : null;
    const r = await query(
      `SELECT p.*, u.username AS user_name
       FROM partner_requests p LEFT JOIN users u ON u.id = p.user_id
       WHERE ($1::text IS NULL OR p.status = $1)
       ORDER BY p.created_at DESC LIMIT 300`,
      [status]
    );
    res.json({ success: true, data: r.rows });
  } catch (err) { next(err); }
};

// ── PUT /api/admin-biz/partner-requests/:id/status ──
exports.adminSetStatus = async (req, res, next) => {
  try {
    const { status } = req.body || {};
    if (!STATUSES.includes(status)) return res.status(400).json({ success: false, message: 'Invalid status.' });
    await ensureTable();
    const r = await query('UPDATE partner_requests SET status = $1 WHERE id::text = $2 RETURNING id, status', [status, req.params.id]);
    if (!r.rows.length) return res.status(404).json({ success: false, message: 'Request not found.' });
    res.json({ success: true, data: r.rows[0] });
  } catch (err) { next(err); }
};
