type RecordLike = Record<string, any>

export interface XmlExportData {
  debtors?: RecordLike[]
  creditors?: RecordLike[]
  parties?: RecordLike[]
  inventory?: RecordLike[]
  sales?: RecordLike[]
  purchases?: RecordLike[]
  expenses?: RecordLike[]
}

function xml(value: unknown): string {
  const text = String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function amount(value: unknown, label: string): number {
  const parsed = typeof value === 'number' ? value : Number(value ?? 0)
  if (!Number.isFinite(parsed)) throw new Error('XML export contains an invalid amount for ' + label + '.')
  return Math.round((parsed + Number.EPSILON) * 100) / 100
}

function money(value: unknown, label: string): string {
  const parsed = amount(value, label)
  return (Object.is(parsed, -0) ? 0 : parsed).toFixed(2)
}

function quantity(value: unknown, label: string): string {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error('XML export contains an invalid quantity for ' + label + '.')
  }
  return String(Number(parsed.toFixed(6)))
}

function tallyDate(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value ?? ''))
  if (!Number.isFinite(date.getTime())) throw new Error('XML export contains an invalid transaction date.')
  return date.getUTCFullYear() +
    String(date.getUTCMonth() + 1).padStart(2, '0') +
    String(date.getUTCDate()).padStart(2, '0')
}

function listItems(value: unknown): RecordLike[] {
  if (typeof value !== 'string' || !value.trim()) {
    if (Array.isArray(value)) {
      if (value.some(entry => !entry || typeof entry !== 'object' || Array.isArray(entry))) {
        throw new Error('XML export found an invalid invoice item row.')
      }
      return value as RecordLike[]
    }
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error('XML export cannot read one or more invoice item lists.')
  }
  if (!Array.isArray(parsed) || parsed.some(entry => !entry || typeof entry !== 'object' || Array.isArray(entry))) {
    throw new Error('XML export found an invalid invoice item list.')
  }
  return parsed as RecordLike[]
}

function message(objectXml: string): string {
  const messageTag = String.fromCharCode(84, 65, 76, 76, 89, 77, 69, 83, 83, 65, 71, 69)
  const udfNamespace = String.fromCharCode(84, 97, 108, 108, 121, 85, 68, 70)
  return '<' + messageTag + ' xmlns:UDF="' + udfNamespace + '">' + objectXml + '</' + messageTag + '>'
}

function envelope(companyName: string, reportName: 'All Masters' | 'Vouchers', messages: string[]): string {
  const requestTag = String.fromCharCode(84, 65, 76, 76, 89, 82, 69, 81, 85, 69, 83, 84)
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<ENVELOPE><HEADER>' + requestTag + '>Import Data</' + requestTag + '></HEADER><BODY><IMPORTDATA>' +
    '<REQUESTDESC><REPORTNAME>' + reportName + '</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>' + xml(companyName) + '</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC>' +
    '<REQUESTDATA>' + messages.join('') + '</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>'
}

function normalizedName(value: unknown): string {
  return String(value ?? '').trim()
}

function settlementLedger(paymentMode: unknown): string {
  const mode = normalizedName(paymentMode).toUpperCase()
  return !mode || mode === 'CASH' ? 'Cash' : 'Bank'
}

function parentGroupName(type: unknown): string {
  return String(type ?? '').toUpperCase() === 'SUPPLIER' ? 'Sundry Creditors' : 'Sundry Debtors'
}

function recordTaxBuckets(items: RecordLike[], targetAmount: number): Map<string, number> {
  const result = new Map<string, number>()
  const add = (name: string, value: number) => result.set(name, (result.get(name) || 0) + value)
  for (const item of items) {
    if (!Array.isArray(item.taxes)) continue
    for (const tax of item.taxes) {
      if (!tax || typeof tax !== 'object') continue
      const taxName = normalizedName(tax.name)
      const taxAmount = Number(tax.amount)
      if (!taxName || !Number.isFinite(taxAmount) || taxAmount <= 0) continue
      if (taxName.toUpperCase() === 'GST') {
        add('CGST', taxAmount / 2)
        add('SGST', taxAmount / 2)
      } else {
        add(taxName, taxAmount)
      }
    }
  }

  const target = Math.max(0, amount(targetAmount, 'tax total'))
  if (target <= 0) return new Map()
  const rawTotal = Array.from(result.values()).reduce((sum, value) => sum + value, 0)
  if (rawTotal <= 0) {
    return new Map([['CGST', target / 2], ['SGST', target - target / 2]])
  }

  const factor = target / rawTotal
  const entries = Array.from(result.entries()).map(([name, value]) => [name, amount(value * factor, name)] as const)
  const roundedTotal = entries.reduce((sum, [, value]) => sum + value, 0)
  const last = entries[entries.length - 1]
  if (last) entries[entries.length - 1] = [last[0], amount(last[1] + target - roundedTotal, last[0])]
  return new Map(entries.filter(([, value]) => value > 0))
}

function ledgerEntry(name: string, value: number, isDeemedPositive: boolean, extra = ''): string {
  return '<ALLLEDGERENTRIES.LIST><LEDGERNAME>' + xml(name) + '</LEDGERNAME>' +
    '<ISDEEMEDPOSITIVE>' + (isDeemedPositive ? 'Yes' : 'No') + '</ISDEEMEDPOSITIVE>' +
    '<AMOUNT>' + money(value, name) + '</AMOUNT>' + extra + '</ALLLEDGERENTRIES.LIST>'
}

function inventoryAllocation(item: RecordLike, master: RecordLike, isOutward: boolean): { xml: string; amount: number } {
  const name = normalizedName(master.name)
  const qty = quantity(item.qty, name)
  const rawAmount = item.amount === undefined || item.amount === null || item.amount === ''
    ? (Number(item.rate) * Number(item.qty) - Number(item.discount || 0))
    : Number(item.amount)
  const lineAmount = amount(rawAmount, name)
  if (lineAmount < 0) throw new Error('XML export found a negative stock line for ' + name + '.')
  const unit = normalizedName(master.unit) || 'PCS'
  const unitRate = Number(qty) > 0 ? lineAmount / Number(qty) : 0
  return {
    amount: lineAmount,
    xml: '<INVENTORYALLOCATIONS.LIST><STOCKITEMNAME>' + xml(name) + '</STOCKITEMNAME>' +
      '<ISDEEMEDPOSITIVE>' + (isOutward ? 'No' : 'Yes') + '</ISDEEMEDPOSITIVE>' +
      '<RATE>' + money(unitRate, name) + '/' + xml(unit) + '</RATE>' +
      '<AMOUNT>' + money(isOutward ? lineAmount : -lineAmount, name) + '</AMOUNT>' +
      '<ACTUALQTY>' + qty + ' ' + xml(unit) + '</ACTUALQTY><BILLEDQTY>' + qty + ' ' + xml(unit) + '</BILLEDQTY>' +
      '<BATCHALLOCATIONS.LIST><GODOWNNAME>Main Location</GODOWNNAME><BATCHNAME>Primary Batch</BATCHNAME>' +
      '<AMOUNT>' + money(isOutward ? lineAmount : -lineAmount, name) + '</AMOUNT>' +
      '<ACTUALQTY>' + qty + ' ' + xml(unit) + '</ACTUALQTY><BILLEDQTY>' + qty + ' ' + xml(unit) + '</BILLEDQTY>' +
      '</BATCHALLOCATIONS.LIST></INVENTORYALLOCATIONS.LIST>',
  }
}

function transactionItems(raw: unknown, inventoryByName: Map<string, RecordLike>, kind: 'sale' | 'purchase'): { allocations: string; goodsAmount: number; serviceAmount: number; items: RecordLike[] } {
  const items = listItems(raw)
  const allocations: string[] = []
  let goodsAmount = 0
  let serviceAmount = 0
  for (const item of items) {
    if (String(item.saleItemType ?? '').toUpperCase() === 'SERVICE') {
      serviceAmount = amount(serviceAmount + amount(item.amount ?? (Number(item.rate) * Number(item.qty) - Number(item.discount || 0)), 'service line'), 'service total')
      continue
    }
    const itemName = normalizedName(item.name)
    if (!itemName) throw new Error('XML export found a stock line without an item name.')
    const inventoryItem = inventoryByName.get(itemName.toLowerCase())
    if (!inventoryItem) {
      throw new Error('Export both XML files before importing: "' + itemName + '" is missing from the BizBook Pro inventory master.')
    }
    const allocation = inventoryAllocation(item, inventoryItem, kind === 'sale')
    allocations.push(allocation.xml)
    goodsAmount = amount(goodsAmount + allocation.amount, 'stock lines')
  }
  return { allocations: allocations.join(''), goodsAmount, serviceAmount, items }
}

function voucher(type: string, number: unknown, date: unknown, partyName: string, narration: string, entries: string[]): string {
  return message('<VOUCHER VCHTYPE="' + xml(type) + '" ACTION="Create" OBJVIEW="Accounting Voucher View">' +
    '<DATE>' + tallyDate(date) + '</DATE><VOUCHERTYPENAME>' + xml(type) + '</VOUCHERTYPENAME>' +
    '<VOUCHERNUMBER>' + xml(number) + '</VOUCHERNUMBER><PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW><ISINVOICE>No</ISINVOICE>' +
    (partyName ? '<PARTYLEDGERNAME>' + xml(partyName) + '</PARTYLEDGERNAME>' : '') +
    '<NARRATION>' + xml(narration) + '</NARRATION>' + entries.join('') + '</VOUCHER>')
}

export function buildMastersXml(companyName: string, data: XmlExportData): string {
  const messages: string[] = []
  const inventory = data.inventory || []
  const stockGroups = new Map<string, string>()
  const units = new Map<string, string>()
  for (const item of inventory) {
    const category = normalizedName(item.category) || 'General'
    const unit = normalizedName(item.unit) || 'PCS'
    if (!stockGroups.has(category.toLowerCase()) && category.toLowerCase() !== 'primary') stockGroups.set(category.toLowerCase(), category)
    if (!units.has(unit.toLowerCase())) units.set(unit.toLowerCase(), unit)
  }

  for (const [key, value] of units) {
    messages.push(message('<UNIT ACTION="Create"><NAME>' + xml(value) + '</NAME><ISSIMPLEUNIT>Yes</ISSIMPLEUNIT><DECIMALPLACES>6</DECIMALPLACES></UNIT>'))
  }
  for (const [, value] of stockGroups) {
    messages.push(message('<STOCKGROUP ACTION="Create"><NAME>' + xml(value) + '</NAME><PARENT>Primary</PARENT></STOCKGROUP>'))
  }

  const ledgers = new Map<string, { name: string; parent: string; openingBalance: number }>()
  const addLedger = (name: unknown, parent: string, openingBalance = 0) => {
    const cleanName = normalizedName(name)
    if (!cleanName || cleanName.toLowerCase() === 'cash') return
    const key = cleanName.toLowerCase()
    if (!ledgers.has(key)) ledgers.set(key, { name: cleanName, parent, openingBalance })
  }

  for (const debtor of data.debtors || []) addLedger(debtor.name, 'Sundry Debtors', -Math.abs(amount(debtor.openingBalance, 'debtor opening balance')))
  for (const creditor of data.creditors || []) addLedger(creditor.name, 'Sundry Creditors', Math.abs(amount(creditor.openingBalance, 'creditor opening balance')))
  for (const party of data.parties || []) {
    const parent = parentGroupName(party.type)
    const openingBalance = Math.abs(amount(party.openingBalance, 'party opening balance'))
    addLedger(party.name, parent, parent === 'Sundry Creditors' ? openingBalance : -openingBalance)
  }
  for (const sale of data.sales || []) {
    if (String(sale.invoiceStatus || '').toUpperCase() !== 'QUOTATION') addLedger(sale.partyName, 'Sundry Debtors')
    for (const item of listItems(sale.items)) for (const [name] of recordTaxBuckets([item], Number(item.totalTax || 0))) addLedger(name, 'Duties & Taxes')
  }
  for (const purchase of data.purchases || []) {
    addLedger(purchase.partyName, 'Sundry Creditors')
    for (const item of listItems(purchase.items)) for (const [name] of recordTaxBuckets([item], Number(item.totalTax || 0))) addLedger(name, 'Duties & Taxes')
  }
  for (const expense of data.expenses || []) addLedger(expense.category || 'Other Expense', 'Indirect Expenses')
  addLedger('Sales Account', 'Sales Accounts')
  addLedger('Purchase Account', 'Purchase Accounts')
  addLedger('Discount Allowed', 'Indirect Expenses')
  addLedger('Bank', 'Bank Accounts')
  addLedger('CGST', 'Duties & Taxes')
  addLedger('SGST', 'Duties & Taxes')
  addLedger('IGST', 'Duties & Taxes')

  for (const ledger of ledgers.values()) {
    messages.push(message('<LEDGER ACTION="Create"><NAME>' + xml(ledger.name) + '</NAME><PARENT>' + xml(ledger.parent) + '</PARENT>' +
      '<ISBILLWISEON>Yes</ISBILLWISEON>' + (ledger.openingBalance ? '<OPENINGBALANCE>' + money(ledger.openingBalance, ledger.name) + '</OPENINGBALANCE>' : '') +
      '</LEDGER>'))
  }

  for (const item of inventory) {
    const name = normalizedName(item.name)
    if (!name) continue
    const unit = normalizedName(item.unit) || 'PCS'
    const category = normalizedName(item.category) || 'General'
    const openingStock = amount(item.openingStock, name + ' opening stock')
    const purchasePrice = amount(item.purchasePrice, name + ' opening rate')
    const openingValue = amount(openingStock * purchasePrice, name + ' opening value')
    messages.push(message('<STOCKITEM ACTION="Create"><NAME>' + xml(name) + '</NAME><PARENT>' + xml(category) + '</PARENT><BASEUNITS>' + xml(unit) + '</BASEUNITS>' +
      '<OPENINGBALANCE>' + money(openingStock, name) + '</OPENINGBALANCE>' +
      (openingStock > 0 ? '<OPENINGRATE>' + money(purchasePrice, name) + '</OPENINGRATE><OPENINGVALUE>' + money(openingValue, name) + '</OPENINGVALUE>' : '') +
      '</STOCKITEM>'))
  }

  return envelope(companyName, 'All Masters', messages)
}

export function buildVouchersXml(companyName: string, data: XmlExportData): string {
  const messages: string[] = []
  const inventoryByName = new Map<string, RecordLike>()
  for (const item of data.inventory || []) {
    const name = normalizedName(item.name)
    if (name) inventoryByName.set(name.toLowerCase(), item)
  }

  for (const sale of data.sales || []) {
    // Quotations are proposals in BizBook Pro, not posted sales.
    if (String(sale.invoiceStatus || '').toUpperCase() === 'QUOTATION') continue
    const subtotal = amount(sale.subtotal, 'sales subtotal')
    const gst = amount(sale.gstAmount, 'sales GST')
    const total = amount(sale.totalAmount, 'sales total')
    const discount = amount(subtotal + gst - total, 'sales discount')
    if (discount < -0.01 || discount > subtotal + 0.01) throw new Error('XML export found an unbalanced sales invoice ' + String(sale.invoiceNumber || '') + '.')
    const lines = transactionItems(sale.items, inventoryByName, 'sale')
    if (lines.items.length && Math.abs(lines.goodsAmount + lines.serviceAmount - subtotal) > 0.02) {
      throw new Error('XML export item lines do not match sales invoice ' + String(sale.invoiceNumber || '') + '.')
    }
    const rawReceived = amount(sale.amountReceived ?? sale.amountPaid, 'sales amount received')
    if (rawReceived < 0 || rawReceived > total + 0.01) throw new Error('XML export found an invalid amount received on invoice ' + String(sale.invoiceNumber || '') + '.')
    const received = Math.min(total, rawReceived)
    const isCash = normalizedName(sale.partyName).toLowerCase() === 'cash'
    const due = isCash ? 0 : amount(total - received, 'sales balance due')
    const entries: string[] = []
    const party = isCash ? 'Cash' : normalizedName(sale.partyName)
    if (!party) throw new Error('XML export found a sale without a customer name.')
    if (due > 0) entries.push(ledgerEntry(party, -due, true))
    if (isCash) entries.push(ledgerEntry('Cash', -total, true))
    else if (received > 0) entries.push(ledgerEntry(settlementLedger(sale.paymentMode), -received, true))
    if (lines.goodsAmount > 0) entries.push(ledgerEntry('Sales Account', lines.goodsAmount, false, lines.allocations))
    if (lines.serviceAmount > 0) entries.push(ledgerEntry('Sales Account', lines.serviceAmount, false))
    if (!lines.items.length && subtotal > 0) entries.push(ledgerEntry('Sales Account', subtotal, false))
    for (const [name, taxAmount] of recordTaxBuckets(lines.items, gst)) entries.push(ledgerEntry(name, taxAmount, false))
    if (discount > 0.001) entries.push(ledgerEntry('Discount Allowed', -discount, true))
    const actual = entries.reduce((sum, entry) => {
      const found = entry.match(/<AMOUNT>(-?[0-9.]+)<\/AMOUNT>/)
      return sum + (found ? Number(found[1]) : 0)
    }, 0)
    if (Math.abs(actual) > 0.02) throw new Error('XML export could not balance sales invoice ' + String(sale.invoiceNumber || '') + '.')
    messages.push(voucher('Sales', sale.invoiceNumber, sale.date, party, 'Invoice: ' + String(sale.invoiceNumber || '') + (sale.notes ? '. ' + String(sale.notes) : ''), entries))
  }

  for (const purchase of data.purchases || []) {
    const subtotal = amount(purchase.subtotal, 'purchase subtotal')
    const gst = amount(purchase.gstAmount, 'purchase GST')
    const total = amount(purchase.totalAmount, 'purchase total')
    if (Math.abs(total - subtotal - gst) > 0.02) throw new Error('XML export found an unbalanced purchase invoice ' + String(purchase.invoiceNumber || '') + '.')
    const lines = transactionItems(purchase.items, inventoryByName, 'purchase')
    if (lines.items.length && Math.abs(lines.goodsAmount + lines.serviceAmount - subtotal) > 0.02) {
      throw new Error('XML export item lines do not match purchase invoice ' + String(purchase.invoiceNumber || '') + '.')
    }
    const rawPaid = amount(purchase.amountPaid, 'purchase amount paid')
    if (rawPaid < 0 || rawPaid > total + 0.01) throw new Error('XML export found an invalid amount paid on invoice ' + String(purchase.invoiceNumber || '') + '.')
    const paid = Math.min(total, rawPaid)
    const due = amount(total - paid, 'purchase balance due')
    const party = normalizedName(purchase.partyName)
    if (!party) throw new Error('XML export found a purchase without a supplier name.')
    const entries: string[] = []
    if (due > 0) entries.push(ledgerEntry(party, due, false))
    if (paid > 0) entries.push(ledgerEntry(settlementLedger(purchase.paymentMode), paid, false))
    if (lines.goodsAmount > 0) entries.push(ledgerEntry('Purchase Account', -lines.goodsAmount, true, lines.allocations))
    if (lines.serviceAmount > 0) entries.push(ledgerEntry('Purchase Account', -lines.serviceAmount, true))
    if (!lines.items.length && subtotal > 0) entries.push(ledgerEntry('Purchase Account', -subtotal, true))
    for (const [name, taxAmount] of recordTaxBuckets(lines.items, gst)) entries.push(ledgerEntry(name, -taxAmount, true))
    const actual = entries.reduce((sum, entry) => {
      const found = entry.match(/<AMOUNT>(-?[0-9.]+)<\/AMOUNT>/)
      return sum + (found ? Number(found[1]) : 0)
    }, 0)
    if (Math.abs(actual) > 0.02) throw new Error('XML export could not balance purchase invoice ' + String(purchase.invoiceNumber || '') + '.')
    messages.push(voucher('Purchase', purchase.invoiceNumber, purchase.date, party, 'Invoice: ' + String(purchase.invoiceNumber || '') + (purchase.notes ? '. ' + String(purchase.notes) : ''), entries))
  }

  for (const expense of data.expenses || []) {
    const expenseAmount = amount(expense.amount, 'expense amount')
    if (expenseAmount <= 0) continue
    const category = normalizedName(expense.category) || 'Other Expense'
    const narration = category + ': ' + normalizedName(expense.description) + (expense.notes ? '. ' + String(expense.notes) : '')
    const entries = [
      ledgerEntry(category, -expenseAmount, true),
      ledgerEntry(settlementLedger(expense.paymentMode), expenseAmount, false),
    ]
    messages.push(voucher('Journal', 'EXP-' + String(expense.id || expense.createdAt || messages.length + 1), expense.date, '', narration, entries))
  }

  return envelope(companyName, 'Vouchers', messages)
}
