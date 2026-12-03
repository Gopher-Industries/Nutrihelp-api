const supabase = require('../dbConnection');

async function getAppointmentsPage({ userId, search, from, to }) {
  let query = supabase.from('appointments').select('*', { count: 'exact' }).range(from, to);

  if (userId) query = query.eq('user_id', userId);
  if (search) query = query.ilike('title', `%${search}%`);

  const { data, error, count } = await query;
  if (error) throw error;

  return { appointments: data, count };
}

async function getWaterIntakeByUserAndDate(userId, date) {
  const { data, error } = await supabase
    .from('water_intake')
    .select('*')
    .eq('user_id', userId)
    .eq('date', date);

  if (error) throw error;
  return data;
}

async function findWaterIntakeId(userId, date) {
  const { data, error } = await supabase
    .from('water_intake')
    .select('id')
    .eq('user_id', userId)
    .eq('date', date)
    .limit(1);

  if (error) throw error;
  return Array.isArray(data) ? data[0]?.id : undefined;
}

async function updateWaterAmount(id, amountMl, date) {
  const { data, error } = await supabase
    .from('water_intake')
    .update({ amount_ml: amountMl, date })
    .eq('id', id)
    .select()
    .single();

  if (error) throw error;
  return data;
}

async function insertWaterAmount(userId, amountMl, date) {
  const { data, error } = await supabase
    .from('water_intake')
    .insert([{ user_id: userId, amount_ml: amountMl, date }])
    .select()
    .single();

  if (error) throw error;
  return data;
}

async function upsertWaterGlasses(userId, glassesConsumed, date, updatedAt) {
  const { data, error } = await supabase.from('water_intake').upsert(
    {
      user_id: userId,
      date,
      glasses_consumed: glassesConsumed,
      updated_at: updatedAt,
    },
    { onConflict: 'user_id,date' }
  );

  if (error) throw error;
  return data;
}

module.exports = {
  getAppointmentsPage,
  getWaterIntakeByUserAndDate,
  findWaterIntakeId,
  updateWaterAmount,
  insertWaterAmount,
  upsertWaterGlasses,
};
