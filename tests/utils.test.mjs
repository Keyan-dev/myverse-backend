import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatMinorAmount,
  parseMajorToMinor,
  serializeJsonSafe,
  subtractMinor,
  sumMinor,
} from '../dist/utils/money.js';
import {
  computeNextDueDate,
  dateStringToPrismaDate,
  getLocalDateString,
  getLocalDayUtcRange,
  getLocalMonthUtcRange,
  prismaDateToDateString,
} from '../dist/utils/dates.js';

test('parseMajorToMinor avoids floating-point rounding drift', () => {
  assert.equal(parseMajorToMinor('0.1', 'INR') + parseMajorToMinor('0.2', 'INR'), 30n);
  assert.equal(parseMajorToMinor('₹75,000', 'INR'), 7500000n);
  assert.equal(parseMajorToMinor('450.5', 'INR'), 45050n);
  assert.equal(parseMajorToMinor('1000', 'JPY'), 1000n);
  assert.throws(() => parseMajorToMinor('10.123', 'INR'));
  assert.throws(() => parseMajorToMinor('abc', 'INR'));
});

test('sumMinor, subtractMinor, formatMinorAmount, and serializeJsonSafe work cleanly', () => {
  const total = sumMinor([45050n, 15000n, 9950n]);
  assert.equal(total, 70000n);
  assert.equal(subtractMinor(total, 20000n), 50000n);
  assert.equal(formatMinorAmount(7500050n, 'INR'), '₹75,000.50');
  assert.equal(formatMinorAmount(-45025n, 'INR'), '-₹450.25');

  const safe = serializeJsonSafe({
    amountMinor: 45050n,
    when: new Date('2027-01-01T10:00:00.000Z'),
    nested: [{ value: 100n }],
  });
  assert.deepEqual(safe, {
    amountMinor: '45050',
    when: '2027-01-01T10:00:00.000Z',
    nested: [{ value: '100' }],
  });
});

test('local date and day UTC range handle Asia/Kolkata midnight correctly', () => {
  // 2026-12-31 19:00 UTC is 2027-01-01 00:30 IST
  assert.equal(getLocalDateString(new Date('2026-12-31T19:00:00.000Z'), 'Asia/Kolkata'), '2027-01-01');
  // 2026-12-31 18:29 UTC is still 2026-12-31 23:59 IST
  assert.equal(getLocalDateString(new Date('2026-12-31T18:29:00.000Z'), 'Asia/Kolkata'), '2026-12-31');

  const day = getLocalDayUtcRange('2027-01-01', 'Asia/Kolkata');
  assert.equal(day.startUtc.toISOString(), '2026-12-31T18:30:00.000Z');
  assert.equal(day.endUtcExclusive.toISOString(), '2027-01-01T18:30:00.000Z');

  const month = getLocalMonthUtcRange('2027-02', 'Asia/Kolkata');
  assert.equal(month.periodStart, '2027-02-01');
  assert.equal(month.periodEnd, '2027-02-28');
  assert.equal(month.startUtc.toISOString(), '2027-01-31T18:30:00.000Z');
  assert.equal(month.endUtcExclusive.toISOString(), '2027-02-28T18:30:00.000Z');
});

test('computeNextDueDate handles month-end and leap-year edges', () => {
  assert.equal(computeNextDueDate('2027-01-01', 'DAILY'), '2027-01-02');
  assert.equal(computeNextDueDate('2027-01-01', 'WEEKLY'), '2027-01-08');
  assert.equal(computeNextDueDate('2027-01-31', 'MONTHLY', 31), '2027-02-28');
  assert.equal(computeNextDueDate('2027-02-28', 'MONTHLY', 31), '2027-03-31');
  assert.equal(computeNextDueDate('2028-01-31', 'MONTHLY', 31), '2028-02-29');
  assert.equal(computeNextDueDate('2024-02-29', 'YEARLY', 29), '2025-02-28');
  assert.equal(computeNextDueDate('2027-12-15', 'MONTHLY', 15), '2028-01-15');
});

test('Prisma @db.Date conversion round-trips cleanly', () => {
  const d = dateStringToPrismaDate('2027-03-15');
  assert.equal(d.toISOString(), '2027-03-15T00:00:00.000Z');
  assert.equal(prismaDateToDateString(d), '2027-03-15');
});
