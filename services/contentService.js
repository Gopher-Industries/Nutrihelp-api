const contentRepository = require('../repositories/contentRepository');
const logger = require('../utils/logger');
const seedData = require('../controller/supportData/faqSeed');

function shapeItem(row, fallbackId) {
  return {
    id: row.id || fallbackId,
    question: row.question,
    answer: row.answer,
    category: row.category || 'General',
    sortOrder: row.sort_order ?? row.sortOrder ?? 0,
  };
}

function buildFaqPayload(items, source) {
  const sorted = [...items].sort((a, b) => {
    if (a.category === b.category) return a.sortOrder - b.sortOrder;
    return a.category.localeCompare(b.category);
  });

  const categories = Array.from(new Set(sorted.map((item) => item.category)));

  return {
    data: {
      items: sorted,
      categories,
      source,
    },
    meta: {
      count: sorted.length,
      generatedAt: new Date().toISOString(),
    },
  };
}

function getSeedFaqPayload() {
  const items = seedData.map((row, index) => shapeItem(row, `seed-${index + 1}`));

  return buildFaqPayload(items, 'seed');
}

async function getFaqPayload(category = '') {
  let rows = null;

  try {
    if (typeof contentRepository.getPublishedFaqs === 'function') {
      rows = await contentRepository.getPublishedFaqs();
    }
  } catch (error) {
    logger.warn('faqController: supabase lookup failed', {
      error: error.message,
    });
  }

  const useDb = Array.isArray(rows) && rows.length > 0;
  let items = useDb
    ? rows.map((row, index) => shapeItem(row, `db-${index + 1}`))
    : seedData.map((row, index) => shapeItem(row, `seed-${index + 1}`));

  if (category) {
    items = items.filter((item) => item.category.toLowerCase() === category);
  }

  return buildFaqPayload(items, useDb ? 'db' : 'seed');
}

async function getArticles() {
  return contentRepository.getArticles();
}

async function getArticleById(id) {
  return contentRepository.getArticleById(id);
}

async function getServiceContents() {
  return contentRepository.getServiceContents();
}

async function getServiceContentsPage(options) {
  return contentRepository.getServiceContentsPage(options);
}

module.exports = {
  getArticles,
  getArticleById,
  getFaqPayload,
  getSeedFaqPayload,
  getServiceContents,
  getServiceContentsPage,
};
