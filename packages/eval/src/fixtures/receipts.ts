/**
 * Twenty synthetic receipts.
 *
 * Synthetic on purpose and labelled as such: these are written here, not
 * photographed, so they are shareable, deterministic, and free of anybody's
 * real spending. What they are not is a substitute for the real thing —
 * handwriting, glare, a crumpled thermal till roll and a bank app's own
 * layout are where extraction actually fails, and the PRD's 92% gate means
 * nothing until it is measured on those. This set is the floor, not the bar.
 *
 * What it does cover is every shape that has broken a ledger before: a
 * currency that has no minor unit, a receipt whose total is not the sum of
 * its lines, a refund, a foreign card charge with two amounts on it, a date
 * written four different ways, and a tip added after the total.
 */

import type { LabelledReceipt } from '../types.ts';

const TODAY = '2026-03-21';

export const RECEIPTS: readonly LabelledReceipt[] = [
  {
    id: 'cafe-simple',
    about: 'The ordinary case: one total, one merchant, one date.',
    text: 'COMMON MAN COFFEE ROASTERS\n22 Martin Rd\n18/03/2026 09:14\nFlat White     6.50\nAlmond croissant 6.30\nTOTAL      SGD 12.80\nVISA ****4421',
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [
      { amountMinor: -1_280, currency: 'SGD', date: '2026-03-18', merchantName: 'Common Man Coffee Roasters' },
    ],
  },
  {
    id: 'jpy-no-minor-unit',
    about: 'Yen has no minor unit: 3,400 is 3400, not 340000.',
    text: 'いちらん 一蘭 渋谷店\n2026年3月9日\nラーメン ￥1,490\n替玉 ￥210\n合計 ￥3,400',
    baseCurrency: 'JPY',
    today: TODAY,
    expected: [{ amountMinor: -3_400, currency: 'JPY', date: '2026-03-09', merchantName: '一蘭' }],
  },
  {
    id: 'total-is-not-the-sum',
    about: 'Lines plus service charge and GST. The total is what was paid.',
    text: 'Tiong Bahru Bakery\n14 Mar 2026\nKouign Amann 5.80\nLatte 6.00\nSubtotal 11.80\nService 10% 1.18\nGST 9% 1.17\nTOTAL 14.15',
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [
      { amountMinor: -1_415, currency: 'SGD', date: '2026-03-14', merchantName: 'Tiong Bahru Bakery' },
    ],
  },
  {
    id: 'foreign-card-charge',
    about: 'Two amounts on one line: the original and what the card took.',
    text: 'DBS Card Transaction\n11 Mar 2026\nHEMA SHANGHAI\nCNY 210.00\nCharged: SGD 39.06\nRate 0.186',
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [{ amountMinor: -21_000, currency: 'CNY', date: '2026-03-11', merchantName: 'Hema' }],
  },
  {
    id: 'refund-is-income',
    about: 'A refund is money coming back: the sign flips.',
    text: 'UNIQLO Orchard\nREFUND\n16 Mar 2026\nOversized tee -39.90\nTOTAL REFUND SGD 39.90',
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [{ amountMinor: 3_990, currency: 'SGD', date: '2026-03-16', merchantName: 'Uniqlo' }],
  },
  {
    id: 'tip-after-total',
    about: 'The tip is added below the printed total; the charge is the larger one.',
    text: "Luke's Oyster Bar\n2026-03-07\nTotal      92.00\nTip        13.80\nAmount charged 105.80",
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [{ amountMinor: -10_580, currency: 'SGD', date: '2026-03-07', merchantName: "Luke's Oyster Bar" }],
  },
  {
    id: 'date-dd-mm-ambiguous',
    about: '03/04/2026 with a UK address is 3 April, not 4 March.',
    text: 'PRET A MANGER\n35 Baker Street, London\n03/04/2026 12:41\nTOTAL £8.45',
    baseCurrency: 'GBP',
    today: '2026-04-20',
    expected: [{ amountMinor: -845, currency: 'GBP', date: '2026-04-03', merchantName: 'Pret A Manger' }],
  },
  {
    id: 'two-receipts-one-screenshot',
    about: 'A screenshot of a bank feed: two charges, two rows.',
    text: 'Today\nGRAB *RIDE  -22.40\nFAIRPRICE XTRA  -45.00\n20 Mar 2026',
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [
      { amountMinor: -2_240, currency: 'SGD', date: '2026-03-20', merchantName: 'Grab' },
      { amountMinor: -4_500, currency: 'SGD', date: '2026-03-20', merchantName: 'FairPrice' },
    ],
  },
  {
    id: 'alipay-screenshot-cn',
    about: 'A payment screenshot in Chinese, amount above the merchant.',
    text: '支付成功\n-68.00\n滴滴出行\n2026-03-19 08:12\n付款方式 余额宝',
    baseCurrency: 'CNY',
    today: TODAY,
    expected: [{ amountMinor: -6_800, currency: 'CNY', date: '2026-03-19', merchantName: '滴滴出行' }],
  },
  {
    id: 'subscription-email',
    about: 'A forwarded receipt email, with the amount in the body.',
    text: 'From: Netflix <info@netflix.com>\nSubject: Your Netflix receipt\n6 March 2026\nStandard with ads — SGD 22.98\nNext billing date: 6 April 2026',
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [
      { amountMinor: -2_298, currency: 'SGD', date: '2026-03-06', merchantName: 'Netflix', categorySlug: 'streaming' },
    ],
  },
  {
    id: 'cash-no-card',
    about: 'A market stall: no card line, no merchant name worth keeping.',
    text: 'Tekka Market stall 42\n15/03/2026\nvegetables 8.60\nCASH',
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [{ amountMinor: -860, currency: 'SGD', date: '2026-03-15', merchantName: null }],
  },
  {
    id: 'rounded-cash-change',
    about: 'Cash rounding: the amount taken is not the amount owed.',
    text: 'KOPITIAM\n17 Mar 2026\nSubtotal 7.32\nRounding -0.02\nTOTAL 7.30\nCash 10.00 Change 2.70',
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [{ amountMinor: -730, currency: 'SGD', date: '2026-03-17', merchantName: 'Kopitiam' }],
  },
  {
    id: 'air-ticket-usd',
    about: 'A USD ticket bought with an SGD card; the receipt shows only USD.',
    text: 'Singapore Airlines\nE-ticket receipt\n02 Mar 2026\nSIN-HND Economy\nFare USD 410.00\nTaxes USD 68.40\nTotal USD 478.40',
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [
      { amountMinor: -47_840, currency: 'USD', date: '2026-03-02', merchantName: 'Singapore Airlines', categorySlug: 'flights' },
    ],
  },
  {
    id: 'split-bill-note',
    about: 'A note from the user, not a receipt: half of a dinner.',
    text: 'paid 84.00 for dinner at Burnt Ends, Ming owes me half',
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [{ amountMinor: -8_400, currency: 'SGD', date: TODAY, merchantName: 'Burnt Ends' }],
  },
  {
    id: 'three-item-voice-note',
    about: 'One spoken sentence, three purchases, one of them foreign.',
    text: 'lunch 35, taxi 22, ramen 1200 JPY',
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [
      { amountMinor: -3_500, currency: 'SGD', date: TODAY, merchantName: null },
      { amountMinor: -2_200, currency: 'SGD', date: TODAY, merchantName: null },
      { amountMinor: -1_200, currency: 'JPY', date: TODAY, merchantName: null },
    ],
  },
  {
    id: 'krw-no-minor-unit',
    about: 'Won has no minor unit either, and the thousands separator is a dot.',
    text: '이디야커피\n2026.03.12\n아메리카노 4.500원\n합계 4.500원',
    baseCurrency: 'KRW',
    today: TODAY,
    expected: [{ amountMinor: -4_500, currency: 'KRW', date: '2026-03-12', merchantName: 'Ediya Coffee' }],
  },
  {
    id: 'salary-credit',
    about: 'Income, not spending: the sign is positive.',
    text: 'DBS Multiplier\nSALARY CREDIT\n25 Mar 2026\n+6,500.00 SGD\nEMPLOYER PTE LTD',
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [
      { amountMinor: 650_000, currency: 'SGD', date: '2026-03-25', merchantName: 'Employer Pte Ltd', categorySlug: 'salary' },
    ],
  },
  {
    id: 'hotel-folio-multi-night',
    about: 'A folio with per-night lines and one balance due.',
    text: 'Hotel Okura\nFolio 44812\nCheck-out 2026-03-10\n08 Mar Room 32,000\n09 Mar Room 32,000\nTax 6,400\nBalance due JPY 70,400',
    baseCurrency: 'JPY',
    today: TODAY,
    expected: [
      { amountMinor: -70_400, currency: 'JPY', date: '2026-03-10', merchantName: 'Hotel Okura', categorySlug: 'accommodation' },
    ],
  },
  {
    id: 'illegible-total',
    about: 'The total is unreadable. Nothing is better than a guess.',
    text: 'SHELL STATION\n21 Mar 2026\nUnleaded 95\nLitres 41.2\nTOTAL ██.██',
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [],
  },
  {
    id: 'not-a-receipt',
    about: 'A boarding pass has no amount on it.',
    text: 'BOARDING PASS\nJAL 712\nSIN → HND\nSeat 34K  Gate C21\n08 Mar 2026 23:55',
    baseCurrency: 'SGD',
    today: TODAY,
    expected: [],
  },
];
