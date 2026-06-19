import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import prisma from '../config/db.js';
import { transactionQueue } from '../queue/queue.js';

const router = express.Router();

const uploadDir = './uploads';
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
  }
});

const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  if (ext === '.csv' || file.mimetype === 'text/csv') {
    cb(null, true);
  } else {
    cb(new Error('Only CSV files are allowed!'), false);
  }
};

const upload = multer({ 
  storage, 
  fileFilter,
  limits: { fileSize: 10 * 1024 * 1024 }
});

router.post('/upload', (req, res) => {
  upload.single('file')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ error: err.message });
    }

    if (!req.file) {
      return res.status(400).json({ error: 'Please upload a CSV file' });
    }

    try {
      const job = await prisma.job.create({
        data: {
          filename: req.file.originalname,
          status: 'pending'
        }
      });

      await transactionQueue.add('process-csv', {
        jobId: job.id,
        filePath: req.file.path
      });

      return res.status(202).json({
        job_id: job.id,
        status: job.status,
        filename: job.filename,
        created_at: job.created_at
      });
    } catch (dbErr) {
      if (req.file && fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      return res.status(500).json({ error: 'Failed to initialize transaction job' });
    }
  });
});

router.get('/:job_id/status', async (req, res) => {
  const { job_id } = req.params;

  try {
    const job = await prisma.job.findUnique({
      where: { id: job_id },
      include: { summary: true }
    });

    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }

    const response = {
      job_id: job.id,
      status: job.status,
      filename: job.filename,
      row_count_raw: job.row_count_raw,
      row_count_clean: job.row_count_clean,
      created_at: job.created_at,
      completed_at: job.completed_at
    };

    if (job.status === 'failed') {
      response.error_message = job.error_message;
    }

    if (job.status === 'completed' && job.summary) {
      response.summary = {
        total_spend_inr: job.summary.total_spend_inr,
        total_spend_usd: job.summary.total_spend_usd,
        top_merchants: job.summary.top_merchants,
        anomaly_count: job.summary.anomaly_count,
        narrative: job.summary.narrative,
        risk_level: job.summary.risk_level
      };
    }

    return res.json(response);
  } catch (err) {
    return res.status(500).json({ error: 'Internal Server Error' });
  }
});

router.get('/:job_id/results', async (req, res) => {
  const { job_id } = req.params;

  try {
    const job = await prisma.job.findUnique({
      where: { id: job_id },
      include: {
        transactions: true,
        summary: true
      }
    });

    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }

    if (job.status !== 'completed') {
      return res.status(400).json({ 
        error: `Job is currently '${job.status}'. Results are only available once the job is completed.` 
      });
    }

    const cleanedTransactions = job.transactions;
    const flaggedAnomalies = job.transactions.filter(t => t.is_anomaly);

    const categoryBreakdown = {};
    for (const t of job.transactions) {
      if (t.status === 'SUCCESS') {
        const cat = t.category;
        if (!categoryBreakdown[cat]) {
          categoryBreakdown[cat] = { category: cat, INR: 0, USD: 0 };
        }
        if (t.currency === 'INR') {
          categoryBreakdown[cat].INR += t.amount;
        } else if (t.currency === 'USD') {
          categoryBreakdown[cat].USD += t.amount;
        }
      }
    }
    
    const spendBreakdown = Object.values(categoryBreakdown).map(item => ({
      category: item.category,
      total_spend_inr: parseFloat(item.INR.toFixed(2)),
      total_spend_usd: parseFloat(item.USD.toFixed(2))
    }));

    return res.json({
      job_id: job.id,
      filename: job.filename,
      status: job.status,
      row_count_raw: job.row_count_raw,
      row_count_clean: job.row_count_clean,
      created_at: job.created_at,
      completed_at: job.completed_at,
      spend_breakdown: spendBreakdown,
      llm_summary: job.summary ? {
        total_spend_inr: job.summary.total_spend_inr,
        total_spend_usd: job.summary.total_spend_usd,
        top_merchants: job.summary.top_merchants,
        anomaly_count: job.summary.anomaly_count,
        narrative: job.summary.narrative,
        risk_level: job.summary.risk_level
      } : null,
      flagged_anomalies: flaggedAnomalies.map(a => ({
        txn_id: a.txn_id,
        date: a.date,
        merchant: a.merchant,
        amount: a.amount,
        currency: a.currency,
        status: a.status,
        category: a.category,
        account_id: a.account_id,
        anomaly_reason: a.anomaly_reason
      })),
      cleaned_transactions: cleanedTransactions.map(t => ({
        txn_id: t.txn_id,
        date: t.date,
        merchant: t.merchant,
        amount: t.amount,
        currency: t.currency,
        status: t.status,
        category: t.category,
        account_id: t.account_id,
        is_anomaly: t.is_anomaly,
        anomaly_reason: t.anomaly_reason,
        llm_category: t.llm_category,
        llm_failed: t.llm_failed
      }))
    });
  } catch (err) {
    return res.status(500).json({ error: 'Internal Server Error' });
  }
});

router.get('/', async (req, res) => {
  const { status } = req.query;

  try {
    const filters = {};
    if (status) {
      filters.status = status.toString();
    }

    const jobs = await prisma.job.findMany({
      where: filters,
      select: {
        id: true,
        filename: true,
        status: true,
        row_count_raw: true,
        row_count_clean: true,
        created_at: true,
        completed_at: true
      },
      orderBy: {
        created_at: 'desc'
      }
    });

    return res.json({
      count: jobs.length,
      jobs
    });
  } catch (err) {
    return res.status(500).json({ error: 'Internal Server Error' });
  }
});

export default router;
