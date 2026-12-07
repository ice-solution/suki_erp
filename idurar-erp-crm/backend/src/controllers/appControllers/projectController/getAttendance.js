const mongoose = require('mongoose');
const Project = mongoose.model('Project');
const {
  hongKongMonthBounds,
  toHongKongDateKey,
} = require('@/helpers/hongKongMoment');

const getAttendance = async (req, res) => {
  try {
    const { projectId } = req.params;
    const { contractorEmployee, startDate, endDate, month } = req.query;

    // 查找項目
    const project = await Project.findById(projectId)
      .populate('onboard.contractorEmployee', 'name contractor')
      .populate('onboard.contractorEmployee.contractor', 'name');

    if (!project) {
      return res.status(404).json({
        success: false,
        message: '項目不存在'
      });
    }

    let attendanceRecords = project.onboard || [];

    // 如果指定了員工，過濾該員工的記錄
    if (contractorEmployee) {
      attendanceRecords = attendanceRecords.filter(
        (record) =>
          record.contractorEmployee &&
          String(record.contractorEmployee._id || record.contractorEmployee) ===
            String(contractorEmployee)
      );
    }

    // 日期範圍：優先 month=YYYY-MM（香港 1 號～月底），否則 startDate／endDate（香港日曆 YYYY-MM-DD）
    let rangeStart = startDate ? String(startDate).slice(0, 10) : null;
    let rangeEnd = endDate ? String(endDate).slice(0, 10) : null;
    if (month) {
      const bounds = hongKongMonthBounds(month);
      if (!bounds) {
        return res.status(400).json({
          success: false,
          message: '月份格式不正確，請用 YYYY-MM',
        });
      }
      rangeStart = bounds.startDate;
      rangeEnd = bounds.endDate;
    }

    if (rangeStart || rangeEnd) {
      if (
        (rangeStart && !/^\d{4}-\d{2}-\d{2}$/.test(rangeStart)) ||
        (rangeEnd && !/^\d{4}-\d{2}-\d{2}$/.test(rangeEnd))
      ) {
        return res.status(400).json({
          success: false,
          message: '日期格式不正確',
        });
      }

      // 用香港日曆日字串比對，避免 GMT+0 Date 邊界漏計／錯計
      attendanceRecords = attendanceRecords.filter((record) => {
        const key = toHongKongDateKey(record.checkInDate);
        if (!key) return false;
        if (rangeStart && key < rangeStart) return false;
        if (rangeEnd && key > rangeEnd) return false;
        return true;
      });
    }

    // 按香港日曆日排序（最新的在前）
    attendanceRecords.sort((a, b) => {
      const ka = toHongKongDateKey(a.checkInDate);
      const kb = toHongKongDateKey(b.checkInDate);
      if (ka === kb) return 0;
      return ka < kb ? 1 : -1;
    });

    return res.status(200).json({
      success: true,
      result: attendanceRecords,
      message: '打咭記錄查詢成功'
    });

  } catch (error) {
    console.error('查詢打咭記錄錯誤:', error);
    return res.status(500).json({
      success: false,
      message: '查詢打咭記錄失敗',
      error: error.message
    });
  }
};

module.exports = getAttendance;


