import fs from 'fs/promises';
import path from 'path';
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

async function runLocalPipelineTest() {
  console.log('--- 🧪 STARTING PIPELINE ALGORITHM VERIFICATION WITH TRANSACTIONS.CSV ---');

  const csvPath = path.resolve('transactions.csv');
  console.log(`Reading CSV file from: ${csvPath}`);
  
  const fileContent = await fs.readFile(csvPath);
  const rawRows = await parseCSV(fileContent);
  console.log('\nStep 1: Raw Transaction Data Count:', rawRows.length);

  console.log('\nStep 2: Running Data Cleaning...');
  const cleaned = cleanTransactions(rawRows);
  console.log('Cleaned Row Count (Duplicates removed):', cleaned.length);

  console.log('\nStep 3: Running Anomaly Detection...');
  const anomalies = detectAnomalies(cleaned);
  const anomalyCount = anomalies.filter(r => r.is_anomaly).length;
  console.log(`Found ${anomalyCount} anomalies in the dataset.`);

  // Print a few sample anomalies
  const sampleAnomalies = anomalies.filter(r => r.is_anomaly).slice(0, 3);
  console.log('Sample Anomaly Records:', JSON.stringify(sampleAnomalies, null, 2));

  console.log('\nStep 4: Running LLM Category Classification (Mock/Real)...');
  const uncategorized = anomalies.filter(r => r.category === 'Uncategorised');
  console.log(`Found ${uncategorized.length} uncategorized rows needing LLM input.`);

  const uncategorizedWithTempIds = uncategorized.map((t, idx) => ({
    ...t,
    id: `temp-llm-id-${idx}`
  }));

  const classificationResults = await classifyTransactionBatch(uncategorizedWithTempIds);
  console.log(`Resolved classifications count: ${classificationResults.length}`);

  // Map results back
  const finalRows = anomalies.map(txn => {
    const isUncategorized = uncategorized.some(
      ut => ut.txn_id === txn.txn_id && 
            ut.date?.getTime() === txn.date?.getTime() &&
            ut.merchant === txn.merchant &&
            ut.amount === txn.amount &&
            ut.currency === txn.currency &&
            ut.account_id === txn.account_id
    );

    if (isUncategorized) {
      const matchIdx = uncategorized.findIndex(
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
          category: llmResult.category,
          llm_category: llmResult.category,
          llm_raw_response: llmResult.llm_raw_response,
          llm_failed: llmResult.llm_failed
        };
      }
    }

    return txn;
  });

  console.log('\nStep 5: Running LLM Narrative Summary (Mock/Real)...');
  const jobStats = calculateStats(finalRows);
  const summary = await generateJobSummary(jobStats, finalRows);
  console.log('Narrative Summary Output:', JSON.stringify(summary, null, 2));

  console.log('\n--- 🎉 PIPELINE ALGORITHM VERIFICATION SUCCESSFUL ---');
}

runLocalPipelineTest().catch(console.error);
