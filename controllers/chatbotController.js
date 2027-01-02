// controllers/chatbotController.js
const { query } = require('../config/db');
const { generateReply } = require('../services/chatbotEngine');

// per-visitor limiter (AI replies cost money): 20 messages / 10 minutes
const hits = new Map();
const limited = (req) => {
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || 'unknown';
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 600000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < 600000)) hits.delete(k);
  return list.length > 20;
};

// ── POST /api/chatbot/message ─────────────────────────────────
exports.sendMessage = async (req, res, next) => {
  try {
    const message = String((req.body && req.body.message) || '').trim();
    const lang = req.body && req.body.lang === 'ar' ? 'ar' : 'en';
    if (!message) return res.status(400).json({ success: false, message: 'Message is required.' });
    if (message.length > 600) return res.status(400).json({ success: false, message: lang === 'ar' ? 'الرسالة طويلة جدًا (الحد 600 حرف).' : 'Message is too long (max 600 characters).' });
    if (limited(req)) return res.status(429).json({ success: false, message: lang === 'ar' ? 'أرسلت رسائل كثيرة. يرجى الانتظار قليلًا ثم المحاولة مرة أخرى.' : 'You are sending messages too fast. Please wait a little and try again.' });

    const userId = req.user ? req.user.id : null;
    let conversationId = (req.body && req.body.conversation_id) || null;

    // only continue a conversation that belongs to this visitor
    let history = [];
    if (conversationId) {
      try {
        const own = await query('SELECT id FROM chatbot_conversations WHERE id::text = $1 AND user_id IS NOT DISTINCT FROM $2::uuid', [String(conversationId), userId]);
        if (!own.rows.length) conversationId = null;
        else {
          const h = await query(
            'SELECT role, message FROM chatbot_messages WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 8',
            [own.rows[0].id]
          );
          history = h.rows.reverse();
        }
      } catch { conversationId = null; }
    }

    const { reply, source } = await generateReply({ message, langHint: lang, history });

    // Save conversation (the chatbot still answers if saving fails)
    try {
      if (!conversationId) {
        const conv = await query(
          'INSERT INTO chatbot_conversations (user_id, session_id) VALUES ($1, $2) RETURNING id',
          [userId, `session_${Date.now()}`]
        );
        conversationId = conv.rows[0] && conv.rows[0].id;
      }
      if (conversationId) {
        await query("INSERT INTO chatbot_messages (conversation_id, role, message) VALUES ($1, 'user', $2)", [conversationId, message]);
        await query("INSERT INTO chatbot_messages (conversation_id, role, message) VALUES ($1, 'bot', $2)", [conversationId, reply]);
      }
    } catch (e) { console.error('[chatbot] could not save conversation:', e.message); }

    res.json({ success: true, data: { reply, conversation_id: conversationId, source } });
  } catch (err) { next(err); }
};

// ── Activities (exported from same file per route config) ─────
const activitiesQuery = query;

exports.getActivities = async (req, res, next) => {
  try {
    const result = await activitiesQuery(`
      SELECT * FROM activities WHERE is_active = TRUE ORDER BY start_date ASC
    `);
    res.json({ success: true, data: result.rows });
  } catch (err) { next(err); }
};

exports.createActivity = async (req, res, next) => {
  try {
    const { title, location, region, start_date, end_date, description } = req.body;
    if (!title?.trim()) return res.status(400).json({ success: false, message: 'Title is required.' });
    const result = await activitiesQuery(`
      INSERT INTO activities (title, location, region, start_date, end_date, description, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *
    `, [title, location, region, start_date || null, end_date || null, description, req.user.id]);
    res.status(201).json({ success: true, message: 'Activity created.', data: result.rows[0] });
  } catch (err) { next(err); }
};

exports.updateActivity = async (req, res, next) => {
  try {
    const { title, location, region, start_date, end_date, description, is_active } = req.body;
    const result = await activitiesQuery(`
      UPDATE activities SET title=$1,location=$2,region=$3,start_date=$4,end_date=$5,description=$6,is_active=$7
      WHERE id=$8 RETURNING *
    `, [title, location, region, start_date || null, end_date || null, description, is_active !== false, req.params.id]);
    if (!result.rows.length) return res.status(404).json({ success: false, message: 'Activity not found.' });
    res.json({ success: true, message: 'Activity updated.', data: result.rows[0] });
  } catch (err) { next(err); }
};

exports.deleteActivity = async (req, res, next) => {
  try {
    await activitiesQuery('UPDATE activities SET is_active = FALSE WHERE id = $1', [req.params.id]);
    res.json({ success: true, message: 'Activity deactivated.' });
  } catch (err) { next(err); }
};

// ── Admin: chatbot config ─────────────────────────────────────
exports.getConfig = async (req, res, next) => {
  try {
    const r = await query('SELECT * FROM chatbot_config ORDER BY key');
    res.json({ success: true, data: r.rows });
  } catch { res.json({ success: true, data: [] }); }
};

exports.updateConfig = async (req, res, next) => {
  try {
    const { configs } = req.body;
    for (const { key, value } of configs) {
      await query(`INSERT INTO chatbot_config (key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2`, [key, value]);
    }
    res.json({ success: true, message: 'Config updated.' });
  } catch (err) { next(err); }
};

exports.getConversations = async (req, res, next) => {
  try {
    const r = await query(`
      SELECT cc.id, cc.created_at, u.username,
             COUNT(cm.id) AS message_count
      FROM chatbot_conversations cc
      LEFT JOIN users u ON u.id = cc.user_id
      LEFT JOIN chatbot_messages cm ON cm.conversation_id = cc.id
      GROUP BY cc.id, u.username
      ORDER BY cc.created_at DESC LIMIT 50
    `);
    res.json({ success: true, data: r.rows });
  } catch { res.json({ success: true, data: [] }); }
};
