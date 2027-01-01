const CURRENCY_DECIMALS = new Map<string, number>([
  ['INR', 2],
  ['USD', 2],
  ['EUR', 2],
  ['GBP', 2],
  ['AED', 2],
  ['JPY', 0],
  ['KWD', 3],
]);

export function getCurrencyDecimals(currency = 'INR'): number {
  return CURRENCY_DECIMALS.get(currency.toUpperCase()) ?? 2;
}

/**
 * Parses a decimal money string (e.g. "450.50", "75,000", "₹1,234.5") into exact
 * BigInt minor units without floating-point arithmetic.
 */
export function parseMajorToMinor(raw: string, currency = 'INR'): bigint {
  const decimals = getCurrencyDecimals(currency);
  const cleaned = raw.trim().replace(/[₹$€£,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) {
    throw new Error(`Invalid monetary amount: "${raw}"`);
  }

  const isNegative = cleaned.startsWith('-');
  const unsigned = isNegative ? cleaned.slice(1) : cleaned;
  const [wholePart, fracPart = ''] = unsigned.split('.');

  if (fracPart.length > decimals) {
    throw new Error(`Amount "${raw}" exceeds ${decimals} decimal places for ${currency.toUpperCase()}`);
  }

  const scale = 10n ** BigInt(decimals);
  const paddedFrac = fracPart.padEnd(decimals, '0');
  const total = BigInt(wholePart) * scale + (decimals > 0 ? BigInt(paddedFrac) : 0n);
  return isNegative ? -total : total;
}

export function sumMinor(values: Iterable<bigint>): bigint {
  let total = 0n;
  for (const value of values) {
    total += value;
  }
  return total;
}

export function subtractMinor(a: bigint, b: bigint): bigint {
  return a - b;
}

export function formatMinorAmount(
  amountMinor: bigint,
  currency = 'INR',
  locale = currency.toUpperCase() === 'INR' ? 'en-IN' : 'en-US'
): string {
  const upperCurrency = currency.toUpperCase();
  const decimals = getCurrencyDecimals(upperCurrency);
  const isNegative = amountMinor < 0n;
  const abs = isNegative ? -amountMinor : amountMinor;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = decimals > 0 ? (abs % scale).toString().padStart(decimals, '0') : '';

  const formatter = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: upperCurrency,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });

  // Format integer whole part cleanly and splice exact fractional digits to avoid float precision loss.
  const parts = formatter.formatToParts(Number(whole));
  const formattedWhole = parts
    .map((part) => {
      if (part.type === 'integer') return part.value;
      if (part.type === 'fraction') return frac;
      return part.value;
    })
    .join('');

  return isNegative ? `-${formattedWhole}` : formattedWhole;
}

/**
 * Recursively converts BigInt values to decimal strings and Date values to ISO strings
 * so Express/MCP JSON serialization never throws.
 */
export function serializeJsonSafe<T>(value: T): unknown {
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => serializeJsonSafe(item));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = serializeJsonSafe(entry);
    }
    return out;
  }
  return value;
}
