const express = require('express');
const { catchErrors } = require('@/handlers/errorHandlers');
const router = express.Router();

const appControllers = require('@/controllers/appControllers');
const { routesList } = require('@/models/utils');
const deletedRecordsList = require('@/controllers/appControllers/deletedRecordsController/list');
const deletedRecordsRestore = require('@/controllers/appControllers/deletedRecordsController/restore');

const routerApp = (entity, controller) => {
  // 具體路由必須在參數路由之前
  
  // Add file upload routes for supplierquote FIRST
  if (entity === 'supplierquote') {
    router.route(`/${entity}/create-with-files`).post(catchErrors(controller['create']));
    router.route(`/${entity}/update-with-files/:id`).patch(catchErrors(controller['update']));
    router.route(`/${entity}/delete-file/:id`).delete(catchErrors(controller['deleteFile']));
    router.route(`/${entity}/export-xero-po`).get(catchErrors(controller['exportXeroPo']));
    router.route(`/${entity}/source-items/:id`).get(catchErrors(controller['getSourceItemsForEdit']));
  }

  router.route(`/${entity}/create`).post(catchErrors(controller['create']));
  router.route(`/${entity}/search`).get(catchErrors(controller['search']));
  router.route(`/${entity}/list`).get(catchErrors(controller['list']));
  router.route(`/${entity}/listAll`).get(catchErrors(controller['listAll']));
  router.route(`/${entity}/filter`).get(catchErrors(controller['filter']));
  router.route(`/${entity}/summary`).get(catchErrors(controller['summary']));

  // Read page prev/next neighbors (must be before param routes)
  if (controller['neighbors']) {
    router.route(`/${entity}/neighbors/:id`).get(catchErrors(controller['neighbors']));
  }

  if (entity === 'invoice' || entity === 'quote' || entity === 'payment') {
    router.route(`/${entity}/mail`).post(catchErrors(controller['mail']));
  }
  
  if (entity === 'invoice') {
    router.route(`/${entity}/linkProject/:id`).patch(catchErrors(controller['linkProject']));
    router
      .route(`/${entity}/whole-project-percentage/:id`)
      .patch(catchErrors(controller['updateWholeProjectPercentage']));
    router.route(`/${entity}/export-xero`).get(catchErrors(controller['exportXero']));
    router.route(`/${entity}/source-items/:id`).get(catchErrors(controller['getSourceItemsForEdit']));
  }

  if (entity === 'quote') {
    router
      .route(`/${entity}/convert/:id`)
      .get(catchErrors(controller['convert']))
      .post(catchErrors(controller['convert']));
    router
      .route(`/${entity}/convertToSupplierQuote/:id`)
      .get(catchErrors(controller['convertToSupplierQuote']))
      .post(catchErrors(controller['convertToSupplierQuote']));
    router.route(`/${entity}/po-order-status/:id`).get(catchErrors(controller['poOrderStatus']));
    router.route(`/${entity}/po-invoice-status/:id`).get(catchErrors(controller['poInvoiceStatus']));
    router.route(`/${entity}/linkProject/:id`).patch(catchErrors(controller['linkProject']));
    router
      .route(`/${entity}/operational-report`)
      .get(catchErrors(controller['getQuoteInvoiceOperationalReport']));
    router
      .route(`/${entity}/my-follow-up-report`)
      .get(catchErrors(controller['getMyFollowUpMonthlyReport']));
    router.route(`/${entity}/po-sync-preview/:id`).get(catchErrors(controller['poSyncPreview']));
    router.route(`/${entity}/po-sync/:id`).post(catchErrors(controller['poSyncExecute']));
  }

  if (entity === 'shipquote') {
    router.route(`/${entity}/linkProject/:id`).patch(catchErrors(controller['linkProject']));
    router
      .route(`/${entity}/convert/:id`)
      .get(catchErrors(controller['convert']))
      .post(catchErrors(controller['convert']));
    router
      .route(`/${entity}/convertToSupplierQuote/:id`)
      .get(catchErrors(controller['convertToSupplierQuote']))
      .post(catchErrors(controller['convertToSupplierQuote']));
    router.route(`/${entity}/po-order-status/:id`).get(catchErrors(controller['poOrderStatus']));
    router.route(`/${entity}/po-invoice-status/:id`).get(catchErrors(controller['poInvoiceStatus']));
    router.route(`/${entity}/po-sync-preview/:id`).get(catchErrors(controller['poSyncPreview']));
    router.route(`/${entity}/po-sync/:id`).post(catchErrors(controller['poSyncExecute']));
  }

  if (entity === 'project') {
    router.route(`/${entity}/sync/:id`).patch(catchErrors(controller['sync']));
    router.route(`/${entity}/check/:invoiceNumber`).get(catchErrors(controller['checkByInvoiceNumber']));
    router.route(`/${entity}/check-invoice-change`).get(catchErrors(controller['checkInvoiceNumberChange']));
    router.route(`/${entity}/export-xero-eo`).get(catchErrors(controller['exportXeroEo']));
    router
      .route(`/${entity}/next-used-contractor-fee-eo`)
      .get(catchErrors(controller['peekNextUsedContractorFeeEo']));
    router.route(`/${entity}/:projectId/salary`).post(catchErrors(controller['addSalary']));
    router.route(`/${entity}/:projectId/salary/:salaryId`).patch(catchErrors(controller['updateSalary']));
    router.route(`/${entity}/:projectId/salary/:salaryId`).delete(catchErrors(controller['deleteSalary']));
    router.route(`/${entity}/:projectId/attendance`).get(catchErrors(controller['getAttendance']));
    router.route(`/${entity}/:projectId/attendance`).post(catchErrors(controller['addAttendance']));
    router.route(`/${entity}/:projectId/attendance/:attendanceId`).patch(catchErrors(controller['updateAttendance']));
    router.route(`/${entity}/:projectId/attendance/:attendanceId`).delete(catchErrors(controller['deleteAttendance']));
    router
      .route(`/${entity}/:projectId/monthly-workdays`)
      .get(catchErrors(controller['getMonthlyWorkDays']));
    router.route(`/${entity}/:projectId/recalculate-workdays`).post(catchErrors(controller['recalculateWorkDays']));
    router.route(`/${entity}/report`).get(catchErrors(controller['getProjectReport']));
    router.route(`/${entity}/contractor-report`).get(catchErrors(controller['getContractorReport']));
    router
      .route(`/${entity}/contractor-employee-report`)
      .get(catchErrors(controller['getContractorEmployeeReport']));
  }

  if (entity === 'ship') {
    router.route(`/${entity}/bindings`).get(catchErrors(controller['bindings']));
    router.route(`/${entity}/statusSummary`).get(catchErrors(controller['statusSummary']));
  }

  if (entity === 'winch') {
    router.route(`/${entity}/bindings`).get(catchErrors(controller['bindings']));
    router.route(`/${entity}/statusSummary`).get(catchErrors(controller['statusSummary']));
  }

  if (entity === 'workprogress') {
    router.route(`/${entity}/upload-image`).post(catchErrors(controller['uploadImage']));
  }

  // 參數路由必須在所有具體路由之後
  router.route(`/${entity}/read/:id`).get(catchErrors(controller['read']));
  router.route(`/${entity}/update/:id`).patch(catchErrors(controller['update']));
  router.route(`/${entity}/delete/:id`).delete(catchErrors(controller['delete']));
};

routesList.forEach(({ entity, controllerName }) => {
  const controller = appControllers[controllerName];
  routerApp(entity, controller);
});

router.route('/deleted-records/list').get(catchErrors(deletedRecordsList));
router.route('/deleted-records/restore').post(catchErrors(deletedRecordsRestore));

module.exports = router;
