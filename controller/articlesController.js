const contentService = require('../services/contentService');

exports.getArticles = async (req, res) => {
  try {
    const data = await contentService.getArticles();

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    if (error.isContentDbError) {
      console.error('getArticles DB error:', error);

      return res.status(500).json({
        success: false,
        error: 'Database error',
        details: error.message,
      });
    }

    return res.status(500).json({
      success: false,
      error: 'Server error',
    });
  }
};

exports.getArticleById = async (req, res) => {
  const { id } = req.params;

  try {
    const data = await contentService.getArticleById(id);

    if (!data) {
      return res.status(404).json({
        success: false,
        error: 'Article not found',
      });
    }

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    if (error.isContentDbError) {
      return res.status(500).json({
        success: false,
        error: error.message,
      });
    }

    return res.status(500).json({
      success: false,
      error: 'Server error',
    });
  }
};
