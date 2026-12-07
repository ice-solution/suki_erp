const mongoose = require('mongoose');
const {
  PREFIX_RANK_SWITCH,
  SUPPLIER_QUOTE_PREFIX_RANK_SWITCH,
  INVOICE_PREFIX_RANK_SWITCH,
  NUMBER_NUM_FIELD,
  NUMBER_SUFFIX_FIELD,
  parseQuoteNumberForSort,
} = require('../../../helpers/paginatedQuoteSort');

function supplierQuotePrefixRank(prefix) {
  if (prefix === 'S' || prefix === 'IP' || prefix === 'IH') return 0;
  if (prefix === 'NO') return 1;
  if (prefix === 'SWP') return 2;
  if (prefix === 'Y') return 3;
  return 4;
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Generic neighbors resolver for {created:-1} search ordering.
 * Returns nearest previous/next doc _id by created desc then _id desc.
 */
async function neighborsByCreatedDesc({ Model, baseMatch, currentId, q, fieldsArray }) {
  const cur = await Model.findOne({ _id: currentId, removed: false }).select('_id created createdAt').lean();
  if (!cur) return { prevId: null, nextId: null };

  const createdVal = cur.createdAt || cur.created || null;

  const match = { ...(baseMatch || {}), removed: false };
  if (q && fieldsArray && fieldsArray.length) {
    const rx = new RegExp(escapeRegex(q), 'i');
    match.$or = fieldsArray.map((f) => ({ [f]: { $regex: rx } }));
  }

  // If created is missing, fall back to pure _id ordering.
  const hasCreated = createdVal != null;

  const prevQuery = hasCreated
    ? {
        ...match,
        $or: [
          { createdAt: { $gt: createdVal } },
          { created: { $gt: createdVal } },
          { $and: [{ createdAt: createdVal }, { _id: { $gt: cur._id } }] },
          { $and: [{ created: createdVal }, { _id: { $gt: cur._id } }] },
        ],
      }
    : { ...match, _id: { $gt: cur._id } };

  const nextQuery = hasCreated
    ? {
        ...match,
        $or: [
          { createdAt: { $lt: createdVal } },
          { created: { $lt: createdVal } },
          { $and: [{ createdAt: createdVal }, { _id: { $lt: cur._id } }] },
          { $and: [{ created: createdVal }, { _id: { $lt: cur._id } }] },
        ],
      }
    : { ...match, _id: { $lt: cur._id } };

  const sortDesc = hasCreated ? { createdAt: -1, created: -1, _id: -1 } : { _id: -1 };
  const sortAsc = hasCreated ? { createdAt: 1, created: 1, _id: 1 } : { _id: 1 };

  const [prevDoc, nextDoc] = await Promise.all([
    Model.findOne(prevQuery).select('_id').sort(sortDesc).lean(),
    Model.findOne(nextQuery).select('_id').sort(sortAsc).lean(),
  ]);

  return { prevId: prevDoc ? String(prevDoc._id) : null, nextId: nextDoc ? String(nextDoc._id) : null };
}

async function neighborsByYearDescNumberAsc({ Model, baseMatch, currentId }) {
  const cur = await Model.findOne({ _id: currentId, removed: false })
    .select('_id year number')
    .lean();
  if (!cur) return { prevId: null, nextId: null };

  const match = { ...(baseMatch || {}), removed: false };

  const prevQuery = {
    ...match,
    $or: [
      { year: { $gt: cur.year } },
      { $and: [{ year: cur.year }, { number: { $lt: cur.number } }] },
    ],
  };
  const nextQuery = {
    ...match,
    $or: [
      { year: { $lt: cur.year } },
      { $and: [{ year: cur.year }, { number: { $gt: cur.number } }] },
    ],
  };

  const [prevDoc, nextDoc] = await Promise.all([
    Model.findOne(prevQuery).select('_id').sort({ year: 1, number: -1 }).lean(),
    Model.findOne(nextQuery).select('_id').sort({ year: -1, number: 1 }).lean(),
  ]);

  return { prevId: prevDoc ? String(prevDoc._id) : null, nextId: nextDoc ? String(nextDoc._id) : null };
}

/** 吊船列表：SML 單號由大到小，同數字再比後綴字母（同發票方法） */
async function neighborsBySmlNumberDesc({ Model, baseMatch, currentId }) {
  const cur = await Model.findOne({ _id: currentId, removed: false })
    .select('_id number')
    .lean();
  if (!cur) return { prevId: null, nextId: null };

  const { num: numberNum, suffix: numberSuffix } = parseQuoteNumberForSort(cur.number);
  const match = { ...(baseMatch || {}), removed: false };

  const pipelineBase = [
    { $match: match },
    { $addFields: { _numberNum: NUMBER_NUM_FIELD, _numberSuffix: NUMBER_SUFFIX_FIELD } },
  ];

  // 列表較上：較大 number
  const prevMatch = {
    $or: [
      { _numberNum: { $gt: numberNum } },
      { $and: [{ _numberNum: numberNum }, { _numberSuffix: { $gt: numberSuffix } }] },
    ],
  };
  // 列表較下：較細 number
  const nextMatch = {
    $or: [
      { _numberNum: { $lt: numberNum } },
      { $and: [{ _numberNum: numberNum }, { _numberSuffix: { $lt: numberSuffix } }] },
    ],
  };

  const [prevAgg, nextAgg] = await Promise.all([
    Model.aggregate([
      ...pipelineBase,
      { $match: prevMatch },
      { $sort: { _numberNum: 1, _numberSuffix: 1 } },
      { $limit: 1 },
      { $project: { _id: 1 } },
    ]),
    Model.aggregate([
      ...pipelineBase,
      { $match: nextMatch },
      { $sort: { _numberNum: -1, _numberSuffix: -1 } },
      { $limit: 1 },
      { $project: { _id: 1 } },
    ]),
  ]);

  return {
    prevId: prevAgg && prevAgg[0] ? String(prevAgg[0]._id) : null,
    nextId: nextAgg && nextAgg[0] ? String(nextAgg[0]._id) : null,
  };
}

/** @deprecated 用 neighborsBySmlNumberDesc；保留別名以免舊引用炸掉 */
const neighborsBySmlNumberAsc = neighborsBySmlNumberDesc;

/**
 * 報價列表：SML → QU → 其他；同前綴內 number 由大到小（同發票）。
 * prev = 列表上一筆（較上），next = 列表下一筆（較下）。
 */
async function neighborsForQuoteDefault({ currentId, q }) {
  const Model = mongoose.model('Quote');
  const cur = await Model.findOne({ _id: currentId, removed: false })
    .select('_id numberPrefix number')
    .lean();
  if (!cur) return { prevId: null, nextId: null };

  const prefixRank =
    cur.numberPrefix === 'SML' ? 0 : cur.numberPrefix === 'QU' ? 1 : 2;
  const { num: numberNum, suffix: numberSuffix } = parseQuoteNumberForSort(cur.number);

  const match = { removed: false };
  if (q && String(q).trim()) {
    const escaped = escapeRegex(String(q).trim());
    const rx = new RegExp(escaped, 'i');
    match.$or = [
      { address: { $regex: rx } },
      { invoiceNumber: { $regex: rx } },
      { contactPerson: { $regex: rx } },
      { numberPrefix: { $regex: rx } },
      {
        $expr: {
          $regexMatch: {
            input: { $concat: [{ $ifNull: ['$numberPrefix', ''] }, '-', { $toString: '$number' }] },
            regex: escaped,
            options: 'i',
          },
        },
      },
    ];
  }

  const pipelineBase = [
    { $match: match },
    {
      $addFields: {
        _prefixRank: PREFIX_RANK_SWITCH,
        _numberNum: NUMBER_NUM_FIELD,
        _numberSuffix: NUMBER_SUFFIX_FIELD,
      },
    },
  ];

  // 列表較上：較細 prefixRank，或同 prefix 較大 number
  const prevMatch = {
    $or: [
      { _prefixRank: { $lt: prefixRank } },
      { $and: [{ _prefixRank: prefixRank }, { _numberNum: { $gt: numberNum } }] },
      {
        $and: [
          { _prefixRank: prefixRank },
          { _numberNum: numberNum },
          { _numberSuffix: { $gt: numberSuffix } },
        ],
      },
    ],
  };
  // 列表較下：較大 prefixRank，或同 prefix 較細 number
  const nextMatch = {
    $or: [
      { _prefixRank: { $gt: prefixRank } },
      { $and: [{ _prefixRank: prefixRank }, { _numberNum: { $lt: numberNum } }] },
      {
        $and: [
          { _prefixRank: prefixRank },
          { _numberNum: numberNum },
          { _numberSuffix: { $lt: numberSuffix } },
        ],
      },
    ],
  };

  const [prevAgg, nextAgg] = await Promise.all([
    Model.aggregate([
      ...pipelineBase,
      { $match: prevMatch },
      { $sort: { _prefixRank: -1, _numberNum: 1, _numberSuffix: 1 } },
      { $limit: 1 },
      { $project: { _id: 1 } },
    ]),
    Model.aggregate([
      ...pipelineBase,
      { $match: nextMatch },
      { $sort: { _prefixRank: 1, _numberNum: -1, _numberSuffix: -1 } },
      { $limit: 1 },
      { $project: { _id: 1 } },
    ]),
  ]);

  return {
    prevId: prevAgg && prevAgg[0] ? String(prevAgg[0]._id) : null,
    nextId: nextAgg && nextAgg[0] ? String(nextAgg[0]._id) : null,
  };
}

/**
 * S單列表：S/IP/IH → NO → SWP → Y → 其他；同前綴內 number 由大到小（同發票）。
 */
async function neighborsForSupplierQuoteDefault({ Model, baseMatch, currentId }) {
  const cur = await Model.findOne({ _id: currentId, removed: false })
    .select('_id numberPrefix number')
    .lean();
  if (!cur) return { prevId: null, nextId: null };

  const prefixRank = supplierQuotePrefixRank(cur.numberPrefix);
  const { num: numberNum, suffix: numberSuffix } = parseQuoteNumberForSort(cur.number);

  const match = { ...(baseMatch || {}), removed: false };
  const pipelineBase = [
    { $match: match },
    {
      $addFields: {
        _prefixRank: SUPPLIER_QUOTE_PREFIX_RANK_SWITCH,
        _numberNum: NUMBER_NUM_FIELD,
        _numberSuffix: NUMBER_SUFFIX_FIELD,
      },
    },
  ];

  const prevMatch = {
    $or: [
      { _prefixRank: { $lt: prefixRank } },
      { $and: [{ _prefixRank: prefixRank }, { _numberNum: { $gt: numberNum } }] },
      {
        $and: [
          { _prefixRank: prefixRank },
          { _numberNum: numberNum },
          { _numberSuffix: { $gt: numberSuffix } },
        ],
      },
    ],
  };
  const nextMatch = {
    $or: [
      { _prefixRank: { $gt: prefixRank } },
      { $and: [{ _prefixRank: prefixRank }, { _numberNum: { $lt: numberNum } }] },
      {
        $and: [
          { _prefixRank: prefixRank },
          { _numberNum: numberNum },
          { _numberSuffix: { $lt: numberSuffix } },
        ],
      },
    ],
  };

  const [prevAgg, nextAgg] = await Promise.all([
    Model.aggregate([
      ...pipelineBase,
      { $match: prevMatch },
      { $sort: { _prefixRank: -1, _numberNum: 1, _numberSuffix: 1 } },
      { $limit: 1 },
      { $project: { _id: 1 } },
    ]),
    Model.aggregate([
      ...pipelineBase,
      { $match: nextMatch },
      { $sort: { _prefixRank: 1, _numberNum: -1, _numberSuffix: -1 } },
      { $limit: 1 },
      { $project: { _id: 1 } },
    ]),
  ]);

  return {
    prevId: prevAgg && prevAgg[0] ? String(prevAgg[0]._id) : null,
    nextId: nextAgg && nextAgg[0] ? String(nextAgg[0]._id) : null,
  };
}

/**
 * 發票列表：SMI → WSE → SP；同前綴內 number（yymmxxx）由大到小。
 * prev = 列表上一筆（較上），next = 列表下一筆（較下）。
 */
async function neighborsForInvoiceDefault({ Model, baseMatch, currentId }) {
  const cur = await Model.findOne({ _id: currentId, removed: false })
    .select('_id numberPrefix number')
    .lean();
  if (!cur) return { prevId: null, nextId: null };

  const prefixRank =
    cur.numberPrefix === 'SMI' ? 0 : cur.numberPrefix === 'WSE' ? 1 : cur.numberPrefix === 'SP' ? 2 : 3;
  const { num: numberNum, suffix: numberSuffix } = parseQuoteNumberForSort(cur.number);

  const match = { ...(baseMatch || {}), removed: false };
  const pipelineBase = [
    { $match: match },
    {
      $addFields: {
        _prefixRank: INVOICE_PREFIX_RANK_SWITCH,
        _numberNum: NUMBER_NUM_FIELD,
        _numberSuffix: NUMBER_SUFFIX_FIELD,
      },
    },
  ];

  // 列表較上：較細 prefixRank，或同 prefix 較大 number
  const prevMatch = {
    $or: [
      { _prefixRank: { $lt: prefixRank } },
      { $and: [{ _prefixRank: prefixRank }, { _numberNum: { $gt: numberNum } }] },
      {
        $and: [
          { _prefixRank: prefixRank },
          { _numberNum: numberNum },
          { _numberSuffix: { $gt: numberSuffix } },
        ],
      },
    ],
  };
  // 列表較下：較大 prefixRank，或同 prefix 較細 number
  const nextMatch = {
    $or: [
      { _prefixRank: { $gt: prefixRank } },
      { $and: [{ _prefixRank: prefixRank }, { _numberNum: { $lt: numberNum } }] },
      {
        $and: [
          { _prefixRank: prefixRank },
          { _numberNum: numberNum },
          { _numberSuffix: { $lt: numberSuffix } },
        ],
      },
    ],
  };

  const [prevAgg, nextAgg] = await Promise.all([
    Model.aggregate([
      ...pipelineBase,
      { $match: prevMatch },
      { $sort: { _prefixRank: -1, _numberNum: 1, _numberSuffix: 1 } },
      { $limit: 1 },
      { $project: { _id: 1 } },
    ]),
    Model.aggregate([
      ...pipelineBase,
      { $match: nextMatch },
      { $sort: { _prefixRank: 1, _numberNum: -1, _numberSuffix: -1 } },
      { $limit: 1 },
      { $project: { _id: 1 } },
    ]),
  ]);

  return {
    prevId: prevAgg && prevAgg[0] ? String(prevAgg[0]._id) : null,
    nextId: nextAgg && nextAgg[0] ? String(nextAgg[0]._id) : null,
  };
}

module.exports = {
  neighborsByCreatedDesc,
  neighborsByYearDescNumberAsc,
  neighborsBySmlNumberAsc,
  neighborsBySmlNumberDesc,
  neighborsForQuoteDefault,
  neighborsForSupplierQuoteDefault,
  neighborsForInvoiceDefault,
};

