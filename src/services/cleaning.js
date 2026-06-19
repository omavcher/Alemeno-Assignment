import csv from 'csv-parser';
import { Readable } from 'stream';

export function parseCSV(buffer) {
  return new Promise((resolve, reject) => {
    const results = [];
    const stream = Readable.from(buffer);
    stream
      .pipe(csv())
      .on('data', (data) => results.push(data))
      .on('end', () => resolve(results))
      .on('error', (err) => reject(err));
  });
}

export function parseDate(dateStr) {
  if (!dateStr) return null;
  const cleanStr = dateStr.trim();
  
  const dashMatch = cleanStr.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if (dashMatch) {
    const day = parseInt(dashMatch[1], 10);
    const month = parseInt(dashMatch[2], 10) - 1;
    const year = parseInt(dashMatch[3], 10);
    return new Date(Date.UTC(year, month, day));
  }
  
  const slashMatch = cleanStr.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (slashMatch) {
    const year = parseInt(slashMatch[1], 10);
    const month = parseInt(slashMatch[2], 10) - 1;
    const day = parseInt(slashMatch[3], 10);
    return new Date(Date.UTC(year, month, day));
  }
  
  const parsed = new Date(cleanStr);
  if (!isNaN(parsed.getTime())) {
    return parsed;
  }
  return null;
}

export function parseAmount(amountVal) {
  if (amountVal === null || amountVal === undefined) return 0;
  if (typeof amountVal === 'number') return amountVal;
  
  const cleaned = amountVal.toString().replace(/[^\d.-]/g, '');
  const parsed = parseFloat(cleaned);
  return isNaN(parsed) ? 0 : parsed;
}

export function cleanStatus(statusStr) {
  if (!statusStr) return 'PENDING';
  return statusStr.trim().toUpperCase();
}

export function cleanCategory(categoryStr) {
  if (!categoryStr || categoryStr.trim() === '') {
    return 'Uncategorised';
  }
  return categoryStr.trim();
}

export function cleanCurrency(currencyStr) {
  if (!currencyStr) return 'INR';
  return currencyStr.trim().toUpperCase();
}

export function removeDuplicates(rows) {
  const seen = new Set();
  return rows.filter(row => {
    const normalizedRow = {};
    for (const key of Object.keys(row)) {
      normalizedRow[key.trim().toLowerCase()] = row[key] ? row[key].toString().trim() : '';
    }

    const key = [
      normalizedRow.txn_id || '',
      normalizedRow.date || '',
      normalizedRow.merchant || '',
      normalizedRow.amount || '',
      normalizedRow.currency || '',
      normalizedRow.status || '',
      normalizedRow.category || '',
      normalizedRow.account_id || '',
      normalizedRow.notes || ''
    ].join('|').toLowerCase();

    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export function cleanTransactions(rawRows) {
  const uniqueRows = removeDuplicates(rawRows);
  
  return uniqueRows.map(row => {
    const n = {};
    for (const key of Object.keys(row)) {
      n[key.trim().toLowerCase()] = row[key];
    }
    
    return {
      txn_id: n.txn_id ? n.txn_id.trim() : null,
      date: parseDate(n.date),
      merchant: n.merchant ? n.merchant.trim() : 'Unknown',
      amount: parseAmount(n.amount),
      currency: cleanCurrency(n.currency),
      status: cleanStatus(n.status),
      category: cleanCategory(n.category),
      account_id: n.account_id ? n.account_id.trim() : 'Unknown',
      notes: n.notes ? n.notes.trim() : ''
    };
  });
}
