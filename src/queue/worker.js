import { Worker } from 'bullmq';
import fs from 'fs/promises';
import dotenv from 'dotenv';
import { connection } from './queue.js';
import prisma from '../config/db.js';
import { parseCSV, cleanTransactions } from '../services/cleaning.js';
import { detectAnomalies } from '../services/anomalies.js';
import { classifyTransactionBatch, generateJobSummary } from '../services/llm.js';

function calculateStats(transactions) {
  let totalSpendInr = 0;
  let totalSpendUsd = 0;
  let anomalyCount = 0;
  const merchantStats = {};

  for (const t of transactions) {
    if (t.status === 'SUCCESS') {
      if (t.currency === 'INR') {
        totalSpendInr += t.amount;
      } else if (t.currency === 'USD') {
        totalSpendUsd += t.amount;
      }
    }

    if (t.is_anomaly) {
      anomalyCount++;
    }

    const m = t.merchant;
    if (!merchantStats[m]) {
      merchantStats[m] = { merchant: m, spendInr: 0, spendUsd: 0, count: 0 };
    }
    if (t.currency === 'INR') {
      merchantStats[m].spendInr += t.amount;
    } else if (t.currency === 'USD') {
      merchantStats[m].spendUsd += t.amount;
    }
    merchantStats[m].count++;
  }

  const sortedMerchants = Object.values(merchantStats)
    .map(item => {
      const normalizedSpend = item.spendInr + (item.spendUsd * 83);
      return {
        merchant: item.merchant,
        spend: normalizedSpend,
        display: `${item.spendInr > 0 ? item.spendInr.toFixed(2) + ' INR' : ''} ${item.spendUsd > 0 ? item.spendUsd.toFixed(2) + ' USD' : ''}`.trim() || '0 INR'
      };
    })
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 3)
    .map(item => ({
      merchant: item.merchant,
      spend: item.display
    }));

  return {
    totalSpendInr,
    totalSpendUsd,
    anomalyCount,
    top3Merchants: sortedMerchants
  };
}

const worker = new Worker('transaction-processing', async (job) => {
  const { jobId, filePath } = job.data;

  await prisma.job.update({
    where: { id: jobId },
    data: { status: 'processing' }
  });

  try {
    const fileContent = await fs.readFile(filePath);
    const rawRows = await parseCSV(fileContent);
    const rawCount = rawRows.length;

    const cleanedRows = cleanTransactions(rawRows);
    const cleanCount = cleanedRows.length;

    await prisma.job.update({
      where: { id: jobId },
      data: {
        row_count_raw: rawCount,
        row_count_clean: cleanCount
      }
    });

    const anomalyCheckedRows = detectAnomalies(cleanedRows);
    const uncategorizedRows = anomalyCheckedRows.filter(t => t.category === 'Uncategorised');

    const uncategorizedWithTempIds = uncategorizedRows.map((t, idx) => ({
      ...t,
      id: `temp-llm-id-${idx}`
    }));

    const batchSize = 25;
    const classificationResults = [];

    for (let i = 0; i < uncategorizedWithTempIds.length; i += batchSize) {
      const batch = uncategorizedWithTempIds.slice(i, i + batchSize);
      const batchResults = await classifyTransactionBatch(batch);
      classificationResults.push(...batchResults);
    }

    const processedTransactions = anomalyCheckedRows.map(txn => {
      const isUncategorized = uncategorizedRows.some(
        ut => ut.txn_id === txn.txn_id && 
              ut.date?.getTime() === txn.date?.getTime() &&
              ut.merchant === txn.merchant &&
              ut.amount === txn.amount &&
              ut.currency === txn.currency &&
              ut.account_id === txn.account_id
      );

      if (isUncategorized) {
        const matchIdx = uncategorizedRows.findIndex(
          ut => ut.txn_id === txn.txn_id && 
                ut.date?.getTime() === txn.date?.getTime() &&
                ut.merchant === txn.merchant &&
                ut.amount === txn.amount &&
                ut.currency === txn.currency &&
                ut.account_id === txn.account_id
        );
        
        const tempId = `temp-llm-id-${matchIdx}`;
        const llmResult = classificationResults.find(r => r.id === tempId);

        if (llmResult) {
          return {
            ...txn,
            llm_category: llmResult.category,
            category: llmResult.category,
            llm_raw_response: llmResult.llm_raw_response,
            llm_failed: llmResult.llm_failed
          };
        }
      }

      return {
        ...txn,
        llm_category: null,
        llm_raw_response: null,
        llm_failed: false
      };
    });

    await prisma.transaction.createMany({
      data: processedTransactions.map(t => ({
        job_id: jobId,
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
        llm_raw_response: t.llm_raw_response,
        llm_failed: t.llm_failed
      }))
    });

    const jobStats = calculateStats(processedTransactions);
    const summaryData = await generateJobSummary(jobStats, processedTransactions);

    await prisma.jobSummary.create({
      data: {
        job_id: jobId,
        total_spend_inr: summaryData.total_spend_inr,
        total_spend_usd: summaryData.total_spend_usd,
        top_merchants: summaryData.top_merchants,
        anomaly_count: summaryData.anomaly_count,
        narrative: summaryData.narrative,
        risk_level: summaryData.risk_level
      }
    });

    await prisma.job.update({
      where: { id: jobId },
      data: {
        status: 'completed',
        completed_at: new Date()
      }
    });

    try {
      await fs.unlink(filePath);
    } catch (e) {
      console.warn(e.message);
    }

  } catch (error) {
    await prisma.job.update({
      where: { id: jobId },
      data: {
        status: 'failed',
        error_message: error.message,
        completed_at: new Date()
      }
    });
  }
}, {
  connection,
  concurrency: 1
});

worker.on('error', (err) => {
  console.error(err);
});
