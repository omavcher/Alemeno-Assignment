export function calculateMedian(arr) {
  if (!arr || arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  
  if (sorted.length % 2 !== 0) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export function detectAnomalies(transactions) {
  const amountsByAccount = {};
  for (const txn of transactions) {
    const acc = txn.account_id;
    if (acc) {
      if (!amountsByAccount[acc]) {
        amountsByAccount[acc] = [];
      }
      amountsByAccount[acc].push(txn.amount);
    }
  }

  const mediansByAccount = {};
  for (const [acc, amounts] of Object.entries(amountsByAccount)) {
    mediansByAccount[acc] = calculateMedian(amounts);
  }

  const domesticBrands = ['swiggy', 'ola', 'irctc', 'zomato', 'paytm', 'phonepe', 'jio recharge'];

  return transactions.map(txn => {
    const reasons = [];
    
    const median = mediansByAccount[txn.account_id] || 0;
    if (median > 0 && txn.amount > 3 * median) {
      reasons.push(`Statistical outlier: amount ${txn.amount} exceeds 3x median (${median.toFixed(2)}) for account ${txn.account_id}`);
    }

    const merchantLower = txn.merchant.toLowerCase();
    const isDomesticBrand = domesticBrands.some(brand => merchantLower.includes(brand));
    if (txn.currency === 'USD' && isDomesticBrand) {
      reasons.push(`Currency anomaly: USD transaction at domestic merchant (${txn.merchant})`);
    }

    const isAnomaly = reasons.length > 0;
    const anomalyReason = isAnomaly ? reasons.join('; ') : null;

    return {
      ...txn,
      is_anomaly: isAnomaly,
      anomaly_reason: anomalyReason
    };
  });
}
