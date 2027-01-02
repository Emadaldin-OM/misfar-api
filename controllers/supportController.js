// controllers/supportController.js – messages sent from the Support page.
// The table is created automatically on first use (CREATE TABLE IF NOT EXISTS), so no manual migration is needed.
const { query } = require('../config/db');

const TOPICS = ['tech', 'account', 'content', 'feedback', 'other'];
const STATUSES = ['new', 'answered', 'closed'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

let ready = null;
const ensureTable = () => {
  if (!ready) {
    ready = query(`
      CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE TABLE IF NOT EXISTS support_requests (
        id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
        topic      VARCHAR(20)  NOT NULL,
        name       VARCHAR(120),
        email      VARCHAR(255) NOT NULL,
        message    TEXT         NOT NULL,
        device     VARCHAR(300),
        status     VARCHAR(20)  NOT NULL DEFAULT 'new' CHECK (status IN ('new','answered','closed')),
        created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_support_requests_status ON support_requests(status, created_at DESC);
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

// ── POST /api/support-requests  (public; logged-in users are linked automatically) ──
exports.create = async (req, res, next) => {
  try {
    const b = req.body || {};
    if (b.website) return res.status(201).json({ success: true, data: {} });   // honeypot
    if (tooMany(req)) return res.status(429).json({ success: false, message: 'Too many requests. Please try again later.' });

    const topic = String(b.topic || '');
    const name = String(b.name || '').trim();
    const email = String(b.email || '').trim();
    const message = String(b.message || '').trim();
    const device = String(b.device || '').trim().slice(0, 300);

    const errors = [];
    if (!TOPICS.includes(topic)) errors.push({ field: 'topic', msg: 'Invalid topic.' });
    if (name.length > 120) errors.push({ field: 'name', msg: 'Name is too long.' });
    if (!EMAIL_RE.test(email) || email.length > 255) errors.push({ field: 'email', msg: 'Please enter a valid email.' });
    if (message.length < 10 || message.length > 2000) errors.push({ field: 'message', msg: 'Message must be 10 to 2000 characters.' });
    if (errors.length) return res.status(400).json({ success: false, message: errors[0].msg, errors });

    await ensureTable();
    const r = await query(
      `INSERT INTO support_requests (user_id, topic, name, email, message, device)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, created_at`,
      [req.user ? req.user.id : null, topic, name || null, email, message, device || null]
    );
    res.status(201).json({ success: true, data: r.rows[0] });
  } catch (err) { next(err); }
};

// ── GET /api/admin-biz/support-requests?status=new ──
exports.adminList = async (req, res, next) => {
  try {
    await ensureTable();
    const status = STATUSES.includes(req.query.status) ? req.query.status : null;
    const r = await query(
      `SELECT p.*, u.username AS user_name
       FROM support_requests p LEFT JOIN users u ON u.id = p.user_id
       WHERE ($1::text IS NULL OR p.status = $1)
       ORDER BY p.created_at DESC LIMIT 300`,
      [status]
    );
    res.json({ success: true, data: r.rows });
  } catch (err) { next(err); }
};

// ── PUT /api/admin-biz/support-requests/:id/status ──
exports.adminSetStatus = async (req, res, next) => {
  try {
    const { status } = req.body || {};
    if (!STATUSES.includes(status)) return res.status(400).json({ success: false, message: 'Invalid status.' });
    await ensureTable();
    const r = await query('UPDATE support_requests SET status = $1 WHERE id::text = $2 RETURNING id, status', [status, req.params.id]);
    if (!r.rows.length) return res.status(404).json({ success: false, message: 'Request not found.' });
    res.json({ success: true, data: r.rows[0] });
  } catch (err) { next(err); }
};
