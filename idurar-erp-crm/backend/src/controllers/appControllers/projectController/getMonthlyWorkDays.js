const mongoose = require('mongoose');
const Project = mongoose.model('Project');
const { hongKongMonthBounds, toHongKongDateKey } = require('@/helpers/hongKongMoment');
const { sumWorkDaysFromRecords } = require('./calculateWorkDays');

/**
 * GET /project/:projectId/monthly-workdays?month=YYYY-MM
 * 以香港時間（GMT+8）該月 1 號～月底計算每位員工工作天數。
 * 不改動 salaries.workDays（全期合計仍供總人工用）。
 */
const getMonthlyWorkDays = async (req, res) => {
  try {
    const { projectId } = req.params;
    const bounds = hongKongMonthBounds(req.query.month);
    if (!bounds) {
      return res.status(400).json({
        success: false,
        message: '月份格式不正確，請用 YYYY-MM',
      });
    }

    const project = await Project.findById(projectId).select('onboard salaries');
    if (!project) {
      return res.status(404).json({
        success: false,
        message: '項目不存在',
      });
    }

    const byEmployee = new Map();
    (project.onboard || []).forEach((attendance) => {
      if (!attendance.contractorEmployee) return;
      const empId = String(attendance.contractorEmployee._id || attendance.contractorEmployee);
      const dateStr = toHongKongDateKey(attendance.checkInDate);
      if (!dateStr || dateStr < bounds.startDate || dateStr > bounds.endDate) return;
      if (!byEmployee.has(empId)) byEmployee.set(empId, []);
      byEmployee.get(empId).push(attendance);
    });

    const workDaysByEmployee = {};
    // 確保 salaries 內員工即使當月 0 天亦有 key
    (project.salaries || []).forEach((salary) => {
      if (!salary.contractorEmployee) return;
      const empId = String(salary.contractorEmployee._id || salary.contractorEmployee);
      workDaysByEmployee[empId] = 0;
    });

    byEmployee.forEach((records, empId) => {
      workDaysByEmployee[empId] = sumWorkDaysFromRecords(records, {
        startKey: bounds.startDate,
        endKey: bounds.endDate,
      });
    });

    return res.status(200).json({
      success: true,
      result: {
        yearMonth: bounds.yearMonth,
        startDate: bounds.startDate,
        endDate: bounds.endDate,
        workDaysByEmployee,
      },
      message: '每月工作天數查詢成功',
    });
  } catch (error) {
    console.error('查詢每月工作天數錯誤:', error);
    return res.status(500).json({
      success: false,
      message: '查詢每月工作天數失敗',
      error: error.message,
    });
  }
};

module.exports = getMonthlyWorkDays;
