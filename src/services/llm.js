import { GoogleGenerativeAI } from '@google/generative-ai';
import dotenv from 'dotenv';

dotenv.config();

const apiKey = process.env.GEMINI_API_KEY;
const isApiKeyPlaceholder = !apiKey || apiKey === 'YOUR_GEMINI_API_KEY_HERE';

let genAI = null;
if (!isApiKeyPlaceholder) {
  genAI = new GoogleGenerativeAI(apiKey);
} else {
  console.warn('⚠️ GEMINI_API_KEY is not configured or is a placeholder. Running LLM service in Mock Fallback Mode.');
}

async function callWithRetry(fn, retries = 3, delay = 1000) {
  let attempt = 0;
  while (attempt <= retries) {
    try {
      return await fn();
    } catch (error) {
      attempt++;
      if (attempt > retries) {
        throw error;
      }
      console.warn(`[LLM Retry] Attempt ${attempt}/${retries} failed. Retrying in ${delay}ms... Error: ${error.message}`);
      await new Promise(resolve => setTimeout(resolve, delay));
      delay *= 2;
    }
  }
}

function getMockCategory(merchant) {
  const m = (merchant || '').toLowerCase();
  if (m.includes('swiggy') || m.includes('zomato')) return 'Food';
  if (m.includes('amazon') || m.includes('flipkart')) return 'Shopping';
  if (m.includes('irctc') || m.includes('makemytrip')) return 'Travel';
  if (m.includes('ola') || m.includes('uber')) return 'Transport';
  if (m.includes('jio') || m.includes('recharge') || m.includes('bill')) return 'Utilities';
  if (m.includes('atm') || m.includes('cash') || m.includes('hdfc')) return 'Cash Withdrawal';
  if (m.includes('bookmyshow') || m.includes('netflix') || m.includes('cinema')) return 'Entertainment';
  return 'Other';
}

export async function classifyTransactionBatch(txns) {
  if (txns.length === 0) return [];

  if (isApiKeyPlaceholder) {
    return txns.map(t => ({
      id: t.id,
      category: getMockCategory(t.merchant),
      llm_raw_response: JSON.stringify({ note: "Mock fallback classification" }),
      llm_failed: false
    }));
  }

  const batchData = txns.map(t => ({
    id: t.id,
    merchant: t.merchant,
    amount: t.amount,
    currency: t.currency,
    notes: t.notes
  }));

  const categoriesList = ['Food', 'Shopping', 'Travel', 'Transport', 'Utilities', 'Cash Withdrawal', 'Entertainment', 'Other'];

  const prompt = `You are a financial transaction categorizer. Classify each of the following transactions into exactly one of these standard categories:
${categoriesList.join(', ')}

Transactions to classify:
${JSON.stringify(batchData, null, 2)}

Respond with a JSON array of objects. Each object must have:
- "id": The transaction id from the input.
- "category": The assigned category matching one of the standard categories. If unsure, assign "Other".
`;

  try {
    const responseText = await callWithRetry(async () => {
      const model = genAI.getGenerativeModel({
        model: 'gemini-2.5-flash',
        generationConfig: { responseMimeType: 'application/json' }
      });
      const result = await model.generateContent(prompt);
      return result.response.text();
    });

    const parsed = JSON.parse(responseText);
    
    return txns.map(t => {
      const classification = Array.isArray(parsed) 
        ? parsed.find(item => item.id === t.id)
        : parsed[t.id];

      if (classification && classification.category) {
        const normalizedCat = categoriesList.find(
          c => c.toLowerCase() === classification.category.toLowerCase()
        ) || 'Other';

        return {
          id: t.id,
          category: normalizedCat,
          llm_raw_response: responseText,
          llm_failed: false
        };
      }

      return {
        id: t.id,
        category: 'Other',
        llm_raw_response: responseText,
        llm_failed: false
      };
    });
  } catch (err) {
    console.error(`[LLM Batch Classification Error] All retries failed: ${err.message}`);
    return txns.map(t => ({
      id: t.id,
      category: 'Uncategorised',
      llm_raw_response: JSON.stringify({ error: err.message }),
      llm_failed: true
    }));
  }
}

export async function generateJobSummary(jobStats, txns) {
  const { totalSpendInr, totalSpendUsd, anomalyCount, top3Merchants } = jobStats;

  const sampleTxns = txns.slice(0, 15).map(t => ({
    merchant: t.merchant,
    amount: t.amount,
    currency: t.currency,
    category: t.category,
    is_anomaly: t.is_anomaly,
    anomaly_reason: t.anomaly_reason
  }));

  if (isApiKeyPlaceholder) {
    const topMerchantNames = top3Merchants.map(m => m.merchant).join(', ');
    const narrative = `Total spending registered was ${totalSpendInr.toFixed(2)} INR and ${totalSpendUsd.toFixed(2)} USD. Major vendors include ${topMerchantNames || 'none'}. Detection mechanisms flagged ${anomalyCount} transactional anomalies requiring scrutiny.`;
    const riskLevel = anomalyCount > 2 ? 'high' : anomalyCount > 0 ? 'medium' : 'low';

    return {
      total_spend_inr: totalSpendInr,
      total_spend_usd: totalSpendUsd,
      top_merchants: top3Merchants,
      anomaly_count: anomalyCount,
      narrative,
      risk_level: riskLevel
    };
  }

  const prompt = `You are a financial risk officer writing a summary report. Analyze the following financial dataset summary and transaction samples:

Summary:
- Total INR Spend: ${totalSpendInr.toFixed(2)}
- Total USD Spend: ${totalSpendUsd.toFixed(2)}
- Flagged Anomalies Count: ${anomalyCount}
- Top Merchants: ${JSON.stringify(top3Merchants)}

Transaction Samples:
${JSON.stringify(sampleTxns, null, 2)}

Provide a structured JSON output with the exact keys:
- "total_spend_inr": (number) ${totalSpendInr}
- "total_spend_usd": (number) ${totalSpendUsd}
- "top_merchants": (JSON array of {merchant, spend}) ${JSON.stringify(top3Merchants)}
- "anomaly_count": (number) ${anomalyCount}
- "narrative": (string) A concise 2-to-3 sentence summary detailing spending habits, top vendors, and any security/anomaly concerns.
- "risk_level": (string) Must be one of: "low", "medium", "high"
`;

  try {
    const responseText = await callWithRetry(async () => {
      const model = genAI.getGenerativeModel({
        model: 'gemini-2.5-flash',
        generationConfig: { responseMimeType: 'application/json' }
      });
      const result = await model.generateContent(prompt);
      return result.response.text();
    });

    const parsed = JSON.parse(responseText);
    
    return {
      total_spend_inr: parsed.total_spend_inr ?? totalSpendInr,
      total_spend_usd: parsed.total_spend_usd ?? totalSpendUsd,
      top_merchants: parsed.top_merchants ?? top3Merchants,
      anomaly_count: parsed.anomaly_count ?? anomalyCount,
      narrative: parsed.narrative || 'Summary narrative could not be generated.',
      risk_level: ['low', 'medium', 'high'].includes(parsed.risk_level) ? parsed.risk_level : 'medium'
    };
  } catch (err) {
    console.error(`[LLM Summary Error] Failed: ${err.message}`);
    const riskLevel = anomalyCount > 2 ? 'high' : anomalyCount > 0 ? 'medium' : 'low';
    return {
      total_spend_inr: totalSpendInr,
      total_spend_usd: totalSpendUsd,
      top_merchants: top3Merchants,
      anomaly_count: anomalyCount,
      narrative: `Transactions processed with total spend of INR ${totalSpendInr.toFixed(2)} and USD ${totalSpendUsd.toFixed(2)}. Out of these, ${anomalyCount} anomalies were flagged.`,
      risk_level: riskLevel
    };
  }
}
