const supabase = require('../dbConnection');

function throwDbError(error) {
  if (error) {
    error.isContentDbError = true;
    throw error;
  }
}

async function getArticles() {
  const { data, error } = await supabase
    .from('articles')
    .select('*')
    .order('created_at', { ascending: false });

  throwDbError(error);
  return data || [];
}

async function getArticleById(id) {
  const { data, error } = await supabase.from('articles').select('*').eq('id', id).maybeSingle();

  throwDbError(error);
  return data;
}

async function getPublishedFaqs() {
  const { data, error } = await supabase
    .from('faq')
    .select('id, question, answer, category, sort_order, is_published')
    .eq('is_published', true);

  throwDbError(error);
  return data || [];
}

async function getServiceContents() {
  const { data, error } = await supabase
    .from('nutrihelp_services')
    .select('title, description, image');

  throwDbError(error);
  return data;
}

async function getServiceContentsPage({ from, to, search, onlineOnly }) {
  let query = supabase
    .from('nutrihelp_services')
    .select('id, title, description, image, online, created_at, updated_at', {
      count: 'exact',
    })
    .order('created_at', { ascending: false })
    .range(from, to);

  if (onlineOnly) {
    query = query.eq('online', true);
  }

  if (search) {
    query = query.or(`title.ilike.%${search}%,description.ilike.%${search}%`);
  }

  const { data, error, count } = await query;

  throwDbError(error);
  return { data, count };
}

module.exports = {
  getArticles,
  getArticleById,
  getPublishedFaqs,
  getServiceContents,
  getServiceContentsPage,
};
