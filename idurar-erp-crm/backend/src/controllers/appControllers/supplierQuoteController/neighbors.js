const mongoose = require('mongoose');
const { neighborsForSupplierQuoteDefault } = require('../_shared/neighbors');

/**
 * GET /supplierquote/neighbors/:id
 * 排序同列表：S/IP/IH → NO → SWP → Y；同前綴單號由大到小（同發票）。
 */
module.exports = async function neighbors(req, res) {
  const id = req.params.id;
  const Model = mongoose.model('SupplierQuote');

  const { prevId, nextId } = await neighborsForSupplierQuoteDefault({
    Model,
    baseMatch: { removed: false },
    currentId: id,
  });
  return res.status(200).json({ success: true, result: { prevId, nextId } });
};
