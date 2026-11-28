const contentService = require('../services/contentService');
const logger = require('../utils/logger');
const {
  createServiceModel,
  updateServiceModel,
  deleteServiceModel,
  addSubscribeModel,
} = require('../model/nutrihelpService.js');
/**
 * Get Nutrihelp Services
 * @param {Request} req - Express request object
 * @param {Response} res - Express response object
 */
const getServiceContents = async (req, res) => {
  try {
    const data = await contentService.getServiceContents();

    return res.status(200).json({
      message: 'Get service contents successfully',
      data,
    });
  } catch (error) {
    if (error.isContentDbError) {
      logger.error('Error getting service contents', {
        error: error.message,
      });

      return res.status(500).json({
        error: 'Failed to get service contents',
      });
    }

    logger.error('Internal server error in getServiceContents', {
      error: error.message,
    });

    return res.status(500).json({
      error: 'Internal server error',
    });
  }
};

const getServiceContentsPage = async (req, res) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const pageSize = parseInt(req.query.pageSize, 10) || 10;
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;
    const search = req.query.search || '';
    const onlineOnly = req.query.online === 'true';

    const { data, count } = await contentService.getServiceContentsPage({
      from,
      to,
      search,
      onlineOnly,
    });

    return res.status(200).json({
      message: 'Service contents fetched successfully',
      page,
      pageSize,
      total: count,
      totalPages: Math.ceil(count / pageSize),
      data,
    });
  } catch (error) {
    if (error.isContentDbError) {
      logger.error('Error getting service contents', {
        error: error.message,
      });

      return res.status(500).json({
        error: 'Failed to get service contents',
      });
    }

    logger.error('Internal server error in getServiceContentsPage', {
      error: error.message,
    });

    return res.status(500).json({
      error: 'Internal server error',
    });
  }
};

const createService = async (req, res) => {
  try {
    const { title, description, image, online = false } = req.body;

    if (!title || !description || !image) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const service = await createServiceModel({
      title,
      description,
      image,
      online,
    });

    res.status(201).json({
      message: 'Service created successfully',
      data: service,
    });
  } catch (error) {
    logger.error('Error creating service', { error: error.message });
    res.status(500).json({ error: error.message });
  }
};

const updateService = async (req, res) => {
  try {
    const { id } = req.params;
    const { title, description, image, online } = req.body;

    if (!id) {
      return res.status(400).json({ error: 'Service ID is required' });
    }

    const service = await updateServiceModel(id, {
      title,
      description,
      image,
      online,
    });

    res.status(200).json({
      message: 'Service updated successfully',
      data: service,
    });
  } catch (error) {
    logger.error('Error updating service', { error: error.message, serviceId: req.params.id });
    res.status(500).json({ error: error.message });
  }
};

const deleteService = async (req, res) => {
  try {
    const { id } = req.params;

    if (!id) {
      return res.status(400).json({ error: 'Service ID is required' });
    }

    await deleteServiceModel(id);

    res.status(200).json({
      message: 'Service deleted successfully',
    });
  } catch (error) {
    logger.error('Error deleting service', { error: error.message, serviceId: req.params.id });
    res.status(500).json({ error: error.message });
  }
};

const addSubscribe = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const subscribe = await addSubscribeModel({
      email,
    });

    res.status(201).json({
      message: 'subscribe created successfully',
      data: subscribe,
    });
  } catch (error) {
    logger.error('Error creating subscribe', { error: error.message, email: req.body.email });
    res.status(500).json({ error: error.message });
  }
};

module.exports = {
  getServiceContents,
  getServiceContentsPage,
  addSubscribe,
  createService,
  updateService,
  deleteService,
};
