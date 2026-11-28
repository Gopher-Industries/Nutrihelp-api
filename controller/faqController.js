const logger = require('../utils/logger');
const support = require('../utils/supportResponse');
const contentService = require('../services/contentService');

async function getFaqs(req, res) {
  try {
    const category = (req.query.category || '').trim().toLowerCase();
    const payload = await contentService.getFaqPayload(category);

    return support.sendSuccess(res, payload.data, {
      meta: payload.meta,
    });
  } catch (error) {
    logger.error('faqController: unexpected failure, returning seed', {
      error: error.message,
    });

    const payload = contentService.getSeedFaqPayload();

    return support.sendSuccess(res, payload.data, {
      meta: payload.meta,
    });
  }
}

module.exports = { getFaqs };
