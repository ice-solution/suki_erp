const mongoose = require('mongoose');
const {
  buildQuoteNumberSearchMatch,
  buildWithinPrefixSearchMatch,
  fetchPaginatedByQuoteNumberSort,
} = require('../../../helpers/paginatedQuoteSort');

const Model = mongoose.model('ShipQuote');

const paginatedList = async (req, res) => {
  const page = req.query.page || 1;
  const limit = parseInt(req.query.items, 10) || 10;
  const skip = page * limit - limit;

  const { sortBy, sortValue, filter, equal } = req.query;
  const q = req.query.q != null ? String(req.query.q).trim() : '';
  const fieldsArray = req.query.fields
    ? String(req.query.fields)
        .split(',')
        .map((f) => String(f || '').trim())
        .filter(Boolean)
    : [];

  const hasPrefixFilter =
    filter != null &&
    String(filter).trim() === 'numberPrefix' &&
    equal != null &&
    String(equal) !== '';

  let matchQuery = { removed: false, type: '吊船' };
  if (filter != null && filter !== '' && filter !== 'undefined' && equal != null && String(equal) !== '') {
    matchQuery[filter] = equal;
  }

  if (q) {
    const searchFields =
      fieldsArray.length > 0
        ? fieldsArray
        : ['address', 'invoiceNumber', 'number', 'numberPrefix'];
    if (hasPrefixFilter) {
      matchQuery = buildWithinPrefixSearchMatch(q, equal, searchFields, {
        removed: false,
        type: '吊船',
      });
    } else {
      matchQuery = buildQuoteNumberSearchMatch(q, searchFields, matchQuery);
    }
  }

  let result;
  let count;

  if (!sortBy) {
    // 預設：SML number 由大到小（同發票）
    result = await fetchPaginatedByQuoteNumberSort(Model, matchQuery, skip, limit, {
      includePrefixRank: false,
      numberSortDir: -1,
      populate: [
        { path: 'createdBy', select: 'name surname email' },
        { path: 'followUpBy', select: 'name surname email' },
      ],
    });
    count = await Model.countDocuments(matchQuery);
  } else {
    const sortObj = { [sortBy]: sortValue || 1 };
    result = await Model.find(matchQuery)
      .skip(skip)
      .limit(limit)
      .sort(sortObj)
      .populate('createdBy', 'name surname email')
      .populate('followUpBy', 'name surname email')
      .exec();
    count = await Model.countDocuments(matchQuery);
  }

  const pages = Math.ceil(count / limit);
  const pagination = { page, pages, count };

  if (count > 0) {
    return res.status(200).json({
      success: true,
      result,
      pagination,
      message: 'Successfully found all documents',
    });
  }
  return res.status(203).json({
    success: true,
    result: [],
    pagination,
    message: 'Collection is Empty',
  });
};

module.exports = paginatedList;
