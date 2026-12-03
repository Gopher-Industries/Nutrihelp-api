const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middleware/authenticateToken');
const normalizeId = require('../utils/normalizeId');
const userWellnessService = require('../services/userWellnessService');

function resolveWaterIntakeUserId(req) {
  const requestUserId = req.query.user_id || req.body?.user_id;
  const currentUserId = req.user?.userId;
  const role = String(req.user?.role || '').toLowerCase();

  if ((role === 'admin' || role === 'nutritionist') && requestUserId) {
    return normalizeId(requestUserId);
  }

  return currentUserId;
}

function normalizeIsoDate(value) {
  return value || new Date().toISOString().split('T')[0];
}

function toAmountMl(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : null;
}

router.get('/', authenticateToken, async (req, res) => {
  try {
    const userId = resolveWaterIntakeUserId(req);
    const date = normalizeIsoDate(req.query.date);

    const data = await userWellnessService.getWaterIntakeByUserAndDate(userId, date);

    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/', authenticateToken, async (req, res) => {
  try {
    const userId = resolveWaterIntakeUserId(req);
    const amountMl = toAmountMl(req.body?.amount_ml);
    const date = normalizeIsoDate(req.body?.date);

    if (!userId || amountMl == null) {
      return res.status(400).json({
        error: 'user_id and amount_ml are required',
      });
    }

    const { data, created } = await userWellnessService.saveWaterAmount(userId, amountMl, date);

    res.status(created ? 201 : 200).json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
