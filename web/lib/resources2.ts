import { accountOptions, has, labelled, named, opt, opts, req, type Resource } from './resources';
import { api } from './api';
import { today } from './format';
import type { Option, Row } from './resources';

const vehicles = () => api<{ id: string; number: string }[]>('/fleet/vehicles').then((r) => r.map((x) => ({ value: x.id, label: x.number })));
const drivers = () => api<{ id: string; name: string }[]>('/fleet/drivers').then((r) => r.map((x) => ({ value: x.id, label: x.name })));
const bankOnly = accountOptions((a) => a.cashBank === 'Bank');
const anyCash = accountOptions((a) => a.cashBank !== '');
const expenses = accountOptions((a) => a.type === 'EXPENSE');
const fixedAssets = accountOptions((a) => a.type === 'ASSET' && a.code.startsWith('15') && a.code !== '1590');
const noAsk = (): Promise<Option[]> => Promise.resolve([]);
void noAsk;

/** Part 22 screens that fit the generic list-and-form pattern. */
export const resources2: Record<string, Resource> = {
  // ── Attendance and leave ──
  'attendance/leave': {
    path: '/leave/requests', addLabel: 'Apply for leave', canCreate: () => true, exportName: 'my-leave',
    columns: [['From', 'from'], ['To', 'to'], ['Days', 'days'], ['Leave', 'leave'], ['Reason', 'reason'], ['Status', 'status'], ['Note', 'note']],
    fields: [
      req('leaveTypeId', 'Leave type', { options: named('/leave/types') }), req('fromDate', 'From', { type: 'date', initial: today() }), req('toDate', 'To', { type: 'date', initial: today() }),
      req('reason', 'Reason'),
    ],
    rowActions: [{ label: 'Cancel', path: (r) => `/leave/requests/${r.id}/cancel`, show: (r) => r.status === 'PENDING' || r.status === 'APPROVED', confirm: 'Cancel this leave request?', done: 'Leave cancelled' }],
  },
  'attendance/approvals': {
    path: '/leave/requests?scope=team', addLabel: '', canCreate: () => false, fields: [], filters: ['status'], exportName: 'leave-requests',
    columns: [['Employee', 'employee'], ['From', 'from'], ['To', 'to'], ['Days', 'days'], ['Leave', 'leave'], ['Reason', 'reason'], ['Status', 'status']],
    rowActions: [
      { label: 'Approve', path: (r) => `/leave/requests/${r.id}/decide`, fixed: () => ({ decision: 'APPROVED' }), show: (r) => r.status === 'PENDING', done: 'Leave approved' },
      { label: 'Reject', path: (r) => `/leave/requests/${r.id}/decide`, fixed: () => ({ decision: 'REJECTED' }), ask: [{ name: 'note', label: 'Reason for rejecting', required: true }], show: (r) => r.status === 'PENDING', done: 'Leave rejected' },
    ],
  },
  'attendance/types': {
    path: '/leave/types', addLabel: 'Add leave type', canCreate: has('attendance.edit'), canEdit: has('attendance.edit'),
    columns: [['Code', 'code'], ['Name', 'name'], ['Days per year', 'daysPerYear'], ['Paid', 'isPaid'], ['Active', 'isActive']],
    fields: [req('code', 'Code (e.g. CL)', { createOnly: true }), req('name', 'Name'), req('daysPerYear', 'Days per year', { type: 'number' }), req('isPaid', 'Paid or unpaid', { options: opts(['true', 'Paid'], ['false', 'Unpaid']) }), { name: 'isActive', label: 'Status', editOnly: true, options: opts(['true', 'Active'], ['false', 'Inactive']) }],
  },
  'attendance/holidays': {
    path: '/holidays', addLabel: 'Add holiday', canCreate: has('attendance.edit'), exportName: 'holidays',
    columns: [['Date', 'date'], ['Holiday', 'name']], fields: [req('date', 'Date', { type: 'date' }), req('name', 'Name')],
    rowActions: [{ label: 'Remove', permission: 'attendance.edit', method: 'DELETE', path: (r) => `/holidays/${r.id}`, confirm: 'Remove this holiday?' }],
  },
  // ── Inventory ──
  'inventory/variances': {
    path: '/stock/counts/variances', addLabel: '', canCreate: () => false, fields: [], filters: ['location'], exportName: 'count-variances',
    columns: [['Date', 'date'], ['Count sheet', 'count'], ['Location', 'location'], ['SKU', 'sku'], ['Product', 'product'], ['Book bags', 'bookBags'], ['Counted', 'countedBags'], ['Difference', 'difference']],
  },
  'dispatch/vehicles': {
    path: '/fleet/vehicles', addLabel: 'Add vehicle', canCreate: has('dispatch.create'), canEdit: has('dispatch.edit'), exportName: 'vehicles',
    columns: [['Vehicle number', 'number'], ['Type', 'kind'], ['Capacity (kg)', 'capacityKg'], ['Owner', 'ownerName'], ['Status', 'isActive']],
    fields: [req('number', 'Vehicle number'), opt('kind', 'Type (truck, pickup…)'), opt('capacityKg', 'Capacity (kg)', { type: 'number' }), opt('ownerName', 'Owner'), { name: 'isActive', label: 'Status', editOnly: true, options: opts(['true', 'Active'], ['false', 'Inactive']) }],
  },
  'dispatch/drivers': {
    path: '/fleet/drivers', addLabel: 'Add driver', canCreate: has('dispatch.create'), canEdit: has('dispatch.edit'), exportName: 'drivers',
    columns: [['Name', 'name'], ['Mobile', 'mobile'], ['Licence no.', 'licenceNo'], ['Licence expiry', 'licenceExpiry'], ['Licence', 'licence'], ['Status', 'isActive']],
    fields: [req('name', 'Name'), opt('mobile', 'Mobile number', { type: 'tel' }), opt('licenceNo', 'Licence number'), opt('licenceExpiry', 'Licence expiry', { type: 'date' }), { name: 'isActive', label: 'Status', editOnly: true, options: opts(['true', 'Active'], ['false', 'Inactive']) }],
  },
  'dispatch/trips': {
    path: '/fleet/trip-costs', addLabel: '', canCreate: () => false, fields: [], exportName: 'trip-costs',
    columns: [['Dispatch', 'dispatch'], ['Date', 'date'], ['Customer', 'customer'], ['Vehicle', 'vehicleNo'], ['Bags', 'bags'], ['Transport cost', 'cost'], ['Cost per bag', 'perBag']],
  },
  // ── Customers ──
  'customers/lapsed': {
    path: '/crm/lapsed?days=30', addLabel: '', canCreate: () => false, fields: [], filters: ['executive', 'territory'], exportName: 'lapsed-customers', link: (r) => `/customers/statement/?id=${r.id}`,
    columns: [['ID', 'code'], ['Customer', 'businessName'], ['Mobile', 'mobile'], ['Territory', 'territory'], ['Executive', 'executive'], ['Last order', 'lastOrder'], ['Days since', 'daysSince']],
  },
  // ── Accounts ──
  'accounts/cheques': {
    path: '/cheques', addLabel: 'Register a post-dated cheque', canCreate: has('accounts.create'), filters: ['status', 'direction'], exportName: 'cheques',
    columns: [['Direction', 'direction'], ['Cheque no.', 'chequeNo'], ['Date', 'date'], ['Party', 'party'], ['Bank', 'bank'], ['Amount', 'amount'], ['Status', 'status'], ['Note', 'note']],
    fields: [
      req('direction', 'Direction', { options: opts(['RECEIVED', 'Received from a customer'], ['ISSUED', 'Issued to a supplier']) }), req('chequeNo', 'Cheque number'), opt('bankName', 'Bank'),
      req('chequeDate', 'Cheque date', { type: 'date', initial: today() }), req('amount', 'Amount (₹)', { type: 'number' }),
      opt('customerId', 'Customer (for received)', { options: labelled('/customers', (r) => `${r.code} ${r.businessName}`) }), opt('supplierId', 'Supplier (for issued)', { options: named('/suppliers') }), opt('note', 'Note'),
    ],
    rowActions: [
      { label: 'Deposited', permission: 'accounts.create', path: (r) => `/cheques/${r.id}/deposit`, show: (r) => r.direction === 'Received' && r.status === 'PENDING', done: 'Marked as deposited' },
      { label: 'Cleared', permission: 'accounts.create', path: (r) => `/cheques/${r.id}/clear`, show: (r) => r.status === 'PENDING' || r.status === 'DEPOSITED', done: 'Cheque cleared',
        ask: [{ name: 'date', label: 'Cleared on', type: 'date', required: true, initial: () => today() }, { name: 'cashBankId', label: 'Bank account (only needed if no voucher exists yet)', options: () => bankOnly() }] },
      { label: 'Bounced', permission: 'accounts.approve', path: (r) => `/cheques/${r.id}/bounce`, show: (r) => r.status === 'PENDING' || r.status === 'DEPOSITED', done: 'Cheque marked as bounced and the entry reversed',
        ask: [{ name: 'date', label: 'Bounced on', type: 'date', required: true, initial: () => today() }, { name: 'reason', label: 'Reason', required: true }, { name: 'charge', label: 'Bank charge (₹)', type: 'number' }] },
      { label: 'Cancel', permission: 'accounts.create', path: (r) => `/cheques/${r.id}/cancel`, show: (r) => r.status === 'PENDING' && !r.hasVoucher, confirm: 'Cancel this cheque?', done: 'Cheque cancelled' },
    ],
  },
  'accounts/discounts': {
    path: '/discounts', addLabel: 'Give a discount', canCreate: has('accounts.approve'), exportName: 'discounts-allowed',
    columns: [['Voucher', 'voucher'], ['Date', 'date'], ['Customer', 'customer'], ['Invoice', 'invoice'], ['Discount', 'amount'], ['Reason', 'reason']],
    fields: [req('customerId', 'Customer', { options: labelled('/customers', (r) => `${r.code} ${r.businessName}`) }), req('date', 'Date', { type: 'date', initial: today() }), req('amount', 'Discount amount (₹)', { type: 'number' }), req('reason', 'Reason')],
  },
  'accounts/writeoffs': {
    path: '/write-offs', addLabel: 'Write off a balance', canCreate: has('accounts.approve'), exportName: 'balances-written-off',
    columns: [['Voucher', 'voucher'], ['Date', 'date'], ['Type', 'kind'], ['Party', 'party'], ['Amount', 'amount'], ['Reason', 'reason'], ['Status', 'status']],
    fields: [opt('customerId', 'Customer (owes us)', { options: labelled('/customers', (r) => `${r.code} ${r.businessName}`) }), opt('supplierId', 'or Supplier (we owe)', { options: labelled('/suppliers', (r) => `${r.code} ${r.name}`) }),
      req('date', 'Date', { type: 'date', initial: today() }), opt('amount', 'Amount (₹), leave blank to clear the whole balance', { type: 'number' }), req('reason', 'Reason')],
  },
  'accounts/claims': {
    path: '/claims?scope=all', addLabel: 'New expense claim', canCreate: () => true, filters: ['status'], exportName: 'expense-claims',
    columns: [['No.', 'number'], ['Date', 'date'], ['Employee', 'employee'], ['Expense', 'expense'], ['Amount', 'amount'], ['Description', 'description'], ['Status', 'status'], ['Note', 'note']],
    fields: [req('date', 'Date', { type: 'date', initial: today() }), req('accountId', 'Expense type', { options: expenses }), req('amount', 'Amount (₹)', { type: 'number' }), req('description', 'What was it for')],
    rowActions: [
      { label: 'Approve', permission: 'accounts.approve', path: (r) => `/claims/${r.id}/decide`, fixed: () => ({ approve: true }), show: (r) => r.status === 'PENDING', done: 'Claim approved' },
      { label: 'Reject', permission: 'accounts.approve', path: (r) => `/claims/${r.id}/decide`, fixed: () => ({ approve: false }), ask: [{ name: 'note', label: 'Reason', required: true }], show: (r) => r.status === 'PENDING', done: 'Claim rejected' },
      { label: 'Pay', permission: 'accounts.create', path: (r) => `/claims/${r.id}/pay`, show: (r) => r.status === 'APPROVED', done: 'Claim paid',
        ask: [{ name: 'date', label: 'Paid on', type: 'date', required: true, initial: () => today() }, { name: 'cashBankId', label: 'Paid from', required: true, options: () => anyCash() }] },
    ],
  },
  'accounts/assets': {
    path: '/assets', addLabel: 'Add asset', canCreate: has('accounts.approve'), exportName: 'fixed-assets',
    columns: [['Code', 'code'], ['Asset', 'name'], ['Purchased', 'purchased'], ['Cost', 'cost'], ['Method', 'method'], ['Depreciation so far', 'accumulated'], ['Book value', 'bookValue'], ['Status', 'status']],
    fields: [
      req('name', 'Name'), req('purchaseDate', 'Purchase date', { type: 'date' }), req('cost', 'Cost (₹)', { type: 'number' }), opt('residualValue', 'Residual value (₹)', { type: 'number' }),
      req('method', 'Method', { options: opts(['SLM', 'Straight line (equal every year)'], ['WDV', 'Reducing balance (% of book value)']) }),
      opt('lifeYears', 'Life in years (straight line)', { type: 'number' }), opt('wdvRate', 'Rate % per year (reducing balance)', { type: 'number' }),
      req('assetAccountId', 'Asset account', { options: fixedAssets }), opt('note', 'Note'),
    ],
    rowActions: [{ label: 'Dispose', permission: 'accounts.approve', path: (r) => `/assets/${r.id}/dispose`, show: (r) => r.status === 'Active', done: 'Asset marked as disposed',
      ask: [{ name: 'date', label: 'Disposed on', type: 'date', required: true, initial: () => today() }, { name: 'note', label: 'Note (sold, scrapped…)' }] }],
  },
  'accounts/tds': {
    path: '/tds', addLabel: 'Record TDS deducted', canCreate: has('accounts.create'), filters: ['status', 'quarter', 'section'], exportName: 'tds',
    columns: [['Date', 'date'], ['Quarter', 'quarter'], ['Supplier', 'supplier'], ['PAN', 'pan'], ['Section', 'section'], ['Base amount', 'base'], ['Rate %', 'rate'], ['TDS', 'tds'], ['Status', 'status'], ['Challan', 'challan']],
    fields: [req('supplierId', 'Supplier', { options: named('/suppliers') }), req('section', 'Section (e.g. 194C)'), req('date', 'Date', { type: 'date', initial: today() }), req('baseAmount', 'Amount TDS is calculated on (₹)', { type: 'number' }), req('rate', 'Rate %', { type: 'number' }), opt('note', 'Note')],
    rowActions: [{ label: 'Deposit', permission: 'accounts.approve', path: () => '/tds/deposit', fixed: (r) => ({ ids: [r.id] }), show: (r) => r.status === 'To deposit', done: 'TDS deposited',
      ask: [{ name: 'date', label: 'Deposited on', type: 'date', required: true, initial: () => today() }, { name: 'cashBankId', label: 'Bank account', required: true, options: () => bankOnly() }, { name: 'challanNo', label: 'Challan number', required: true }] }],
  },
  'outlets/closings': {
    path: '/outlets/closings', addLabel: '', canCreate: () => false, fields: [], filters: ['outlet'], exportName: 'outlet-closings',
    columns: [['Date', 'date'], ['Outlet', 'outlet'], ['Opening cash', 'opening'], ['Cash in', 'cashIn'], ['Cash out', 'cashOut'], ['Expected', 'expected'], ['Counted', 'counted'], ['Difference', 'difference'], ['Sales', 'sales'], ['Note', 'note']],
  },
  // ── Sales tools and raw materials ──
  'pricing/costs': {
    path: '/costs', addLabel: 'Enter cost per bag', canCreate: has('pricing.create'), exportName: 'cost-per-bag',
    columns: [['Product', 'product'], ['Cost per bag (₹)', 'costPerBag'], ['Effective from', 'effectiveFrom'], ['Note', 'note']],
    fields: [req('productId', 'Product', { options: labelled('/products', (r) => `${r.sku} ${r.name}`) }), req('costPerBag', 'Cost per bag (₹)', { type: 'number' }), req('effectiveFrom', 'Effective from', { type: 'date', initial: today() }), opt('note', 'Note (e.g. maize rate used)')],
  },
  'customers/risk': {
    path: '/customers/risk', addLabel: '', canCreate: () => false, fields: [], exportName: 'customer-risk',
    columns: [['Customer', 'customer'], ['Executive', 'executive'], ['Risk', 'risk'], ['Score', 'score'], ['Balance', 'balance'], ['Overdue', 'overdue'], ['Credit limit', 'creditLimit'], ['Why', 'reasons']],
  },
  'purchases/materials': {
    path: '/materials', addLabel: 'Add raw material', canCreate: has('purchases.create'), canEdit: has('purchases.edit'), exportName: 'raw-materials',
    columns: [['Code', 'code'], ['Material', 'name'], ['Stock (kg)', 'stockKg'], ['Reorder at (kg)', 'reorderKg'], ['', 'low'], ['Active', 'active']],
    fields: [req('name', 'Material name'), opt('reorderKg', 'Reorder level (kg)', { type: 'number' })],
  },
  'purchases/rawstock': {
    path: '/materials/stock', addLabel: '', canCreate: () => false, fields: [], exportName: 'raw-material-stock',
    columns: [['Material', 'material'], ['Location', 'location'], ['Stock (kg)', 'stockKg'], ['Avg rate per kg (₹)', 'avgRatePerKg'], ['Value (₹)', 'value'], ['', 'low']],
  },
  'purchases/movements': {
    path: '/materials/movements', addLabel: '', canCreate: () => false, fields: [], exportName: 'raw-material-movements',
    columns: [['Date', 'date'], ['Material', 'material'], ['Location', 'location'], ['Type', 'kind'], ['Kg', 'qtyKg'], ['Rate per kg', 'rate'], ['Note', 'note']],
  },
  'purchases/rates': {
    path: '/materials/rates', addLabel: '', canCreate: () => false, fields: [], exportName: 'supplier-rates',
    columns: [['Material', 'material'], ['Supplier', 'supplier'], ['Last rate', 'lastRate'], ['Last bought', 'lastDate'], ['Average', 'avgRate'], ['Lowest', 'minRate'], ['Highest', 'maxRate'], ['Total kg', 'totalKg'], ['Receipts', 'receipts']],
  },
  'purchases/ratetrend': {
    path: '/materials/rates?view=monthly', addLabel: '', canCreate: () => false, fields: [], exportName: 'supplier-rate-trend',
    columns: [['Material', 'material'], ['Month', 'month'], ['Supplier', 'supplier'], ['Average rate', 'avgRate'], ['Lowest', 'minRate'], ['Highest', 'maxRate'], ['Kg', 'totalKg']],
  },
};
export type { Row };
export { vehicles, drivers, labelled };
