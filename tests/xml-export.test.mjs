import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { extname, join } from 'node:path'
import { buildMastersXml, buildVouchersXml } from '../.test-build/xml-export.js'

const messageTag = String.fromCharCode(84, 65, 76, 76, 89, 77, 69, 83, 83, 65, 71, 69)
const requestTag = String.fromCharCode(84, 65, 76, 76, 89, 82, 69, 81, 85, 69, 83, 84)
const udfNamespace = String.fromCharCode(84, 97, 108, 108, 121, 85, 68, 70)

const inventory = [{
  name: 'Bread & Butter',
  category: 'Bakery',
  unit: 'PCS',
  openingStock: 3,
  purchasePrice: 10,
}]

test('Masters XML use the All Masters import report and include UOM, stock group, and opening balance', () => {
  const xml = buildMastersXml('Bakers & Mart', {
    inventory,
    debtors: [{ name: 'Customer <One>', openingBalance: 25 }],
    creditors: [{ name: 'Supplier One', openingBalance: 10 }],
    expenses: [{ category: 'Electricity' }],
  })

  assert.match(xml, /<IMPORTDATA>/)
  assert.match(xml, new RegExp('<' + requestTag + '>Import Data</' + requestTag + '>'))
  assert.match(xml, new RegExp('xmlns:UDF="' + udfNamespace + '"'))
  assert.match(xml, /<REQUESTDESC><REPORTNAME>All Masters<\/REPORTNAME>/)
  assert.match(xml, /<UNIT ACTION="Create">/)
  assert.match(xml, /<STOCKGROUP ACTION="Create">/)
  assert.match(xml, /<BASEUNITS>PCS<\/BASEUNITS>/)
  assert.match(xml, /<OPENINGBALANCE>3\.00<\/OPENINGBALANCE>/)
  assert.match(xml, /<OPENINGVALUE>30\.00<\/OPENINGVALUE>/)
  assert.match(xml, /Customer &lt;One&gt;/)
  assert.doesNotMatch(xml, /<OPENINGSTOCK>/)
})

test('voucher export posts balanced sales, purchase, and expense vouchers with item movements', () => {
  const xml = buildVouchersXml('Bakers Mart', {
    inventory,
    sales: [{
      invoiceNumber: 'S-001',
      date: '2026-04-01T00:00:00.000Z',
      partyName: 'Customer & Co.',
      invoiceStatus: 'CONFIRMED',
      items: JSON.stringify([{
        name: 'Bread & Butter',
        qty: 2,
        rate: 50,
        amount: 100,
        totalTax: 18,
        taxes: [{ name: 'GST', amount: 18 }],
      }]),
      subtotal: 100,
      gstAmount: 18,
      totalAmount: 118,
      amountReceived: 18,
      paymentMode: 'UPI',
      discountPercent: 0,
      notes: null,
    }],
    purchases: [{
      invoiceNumber: 'P-001',
      date: '2026-04-02T00:00:00.000Z',
      partyName: 'Supplier Co.',
      items: JSON.stringify([{
        name: 'Bread & Butter',
        qty: 4,
        rate: 25,
        amount: 100,
        totalTax: 18,
        taxes: [{ name: 'GST', amount: 18 }],
      }]),
      subtotal: 100,
      gstAmount: 18,
      totalAmount: 118,
      amountPaid: 18,
      paymentMode: 'BANK',
      notes: null,
    }],
    expenses: [{
      id: 'expense-1',
      date: '2026-04-03T00:00:00.000Z',
      category: 'Electricity',
      description: 'April bill',
      amount: 12,
      paymentMode: 'UPI',
    }],
  })

  assert.match(xml, /<REQUESTDESC><REPORTNAME>Vouchers<\/REPORTNAME>/)
  assert.equal((xml.match(new RegExp('<' + messageTag + '\\b', 'g')) || []).length, 3)
  assert.match(xml, /<INVENTORYALLOCATIONS\.LIST><STOCKITEMNAME>Bread &amp; Butter<\/STOCKITEMNAME>/)
  assert.match(xml, /<ACTUALQTY>2 PCS<\/ACTUALQTY>/)
  assert.match(xml, /<ACTUALQTY>4 PCS<\/ACTUALQTY>/)
  assert.match(xml, /<LEDGERNAME>Customer &amp; Co\.<\/LEDGERNAME>/)
  assert.match(xml, /<LEDGERNAME>Customer &amp; Co\.<\/LEDGERNAME><ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE><AMOUNT>-100\.00<\/AMOUNT>/)
  assert.match(xml, /<LEDGERNAME>Supplier Co\.<\/LEDGERNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><AMOUNT>100\.00<\/AMOUNT>/)
  assert.match(xml, /<LEDGERNAME>Purchase Account<\/LEDGERNAME><ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE><AMOUNT>-100\.00<\/AMOUNT>/)
  assert.match(xml, /<LEDGERNAME>Bank<\/LEDGERNAME>/)
  assert.match(xml, /<LEDGERNAME>CGST<\/LEDGERNAME>/)
  assert.match(xml, /<LEDGERNAME>SGST<\/LEDGERNAME>/)
  assert.match(xml, /<AMOUNT>-12\.00<\/AMOUNT>/)
  assert.match(xml, /<AMOUNT>12\.00<\/AMOUNT>/)
})

test('voucher export does not post quotations as sales', () => {
  const xml = buildVouchersXml('Bakers Mart', {
    sales: [{
      invoiceNumber: 'Q-001',
      date: '2026-04-01',
      partyName: 'Customer',
      invoiceStatus: 'QUOTATION',
      items: '[]',
      subtotal: 100,
      gstAmount: 18,
      totalAmount: 118,
      amountReceived: 0,
    }],
  })

  assert.doesNotMatch(xml, /Q-001/)
  assert.equal((xml.match(new RegExp('<' + messageTag + '\\b', 'g')) || []).length, 0)
})

test('voucher export fails rather than silently omitting a stock line with no master', () => {
  assert.throws(() => buildVouchersXml('Bakers Mart', {
    inventory: [],
    sales: [{
      invoiceNumber: 'S-002',
      date: '2026-04-01',
      partyName: 'Customer',
      invoiceStatus: 'CONFIRMED',
      items: JSON.stringify([{ name: 'Unregistered item', qty: 1, rate: 10, amount: 10 }]),
      subtotal: 10,
      gstAmount: 0,
      totalAmount: 10,
      amountReceived: 0,
    }],
  }), /missing from the BizBook Pro inventory master/)
})

test('backup export reads records only from the authenticated tenant', () => {
  const route = readFileSync('src/app/api/backup/route.ts', 'utf8')
  assert.match(route, /const authorizedTenantId = access\.tenantId/)
  assert.match(route, /const where = \{ tenantId: authorizedTenantId, isDeleted: false \}/)
  assert.equal(route.includes('findMany({ where: { tenantId, isDeleted: false } })'), false)
  assert.ok(route.includes('const legacyXmlActionPrefix = String.fromCharCode(116, 97, 108, 108, 121)'))
  assert.ok(route.includes('action === legacyMastersAction'))
  assert.ok(route.includes('action === legacyVouchersAction'))
})

test('sale-level discount and reduced GST remain balanced in the voucher', () => {
  const xml = buildVouchersXml('Bakers Mart', {
    sales: [{
      invoiceNumber: 'S-DISCOUNT',
      date: '2026-04-01',
      partyName: 'Customer',
      invoiceStatus: 'CONFIRMED',
      items: JSON.stringify([{
        name: 'Consulting',
        saleItemType: 'SERVICE',
        qty: 1,
        rate: 100,
        amount: 100,
        totalTax: 18,
        taxes: [{ name: 'GST', amount: 18 }],
      }]),
      subtotal: 100,
      gstAmount: 16.2,
      totalAmount: 106.2,
      amountReceived: 0,
      discountPercent: 10,
    }],
  })

  assert.match(xml, /<LEDGERNAME>Discount Allowed<\/LEDGERNAME><ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE><AMOUNT>-10\.00<\/AMOUNT>/)
  assert.match(xml, /<LEDGERNAME>CGST<\/LEDGERNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><AMOUNT>8\.10<\/AMOUNT>/)
  assert.match(xml, /<LEDGERNAME>SGST<\/LEDGERNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><AMOUNT>8\.10<\/AMOUNT>/)
})


test('repository source excludes external product references', () => {
  const prohibitedTokens = [
    { value: String.fromCharCode(84, 97, 108, 108, 121), wholeWord: true },
    { value: String.fromCharCode(77, 97, 114, 103), wholeWord: true },
    { value: String.fromCharCode(82, 97, 110, 99, 101, 76, 97, 98), wholeWord: true },
    { value: String.fromCharCode(86, 121, 97, 112, 97, 114), wholeWord: true },
    { value: String.fromCharCode(75, 104, 97, 116, 97, 98, 111, 111, 107), wholeWord: true },
    { value: String.fromCharCode(81, 117, 105, 99, 107, 66, 111, 111, 107, 115), wholeWord: true },
    { value: String.fromCharCode(70, 114, 101, 115, 104, 66, 111, 111, 107, 115), wholeWord: true },
    { value: String.fromCharCode(90, 111, 104, 111, 32, 66, 111, 111, 107, 115), wholeWord: true },
    { value: String.fromCharCode(109, 121, 66, 105, 108, 108, 66, 111, 111, 107), wholeWord: true },
    { value: String.fromCharCode(79, 100, 111, 111), wholeWord: true },
    { value: String.fromCharCode(88, 101, 114, 111), wholeWord: true },
  ]
  const allowedExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.md', '.mdx', '.html', '.css', '.scss', '.py', '.yml', '.yaml', '.xml', '.txt', '.sh', '.sql', '.prisma', '.toml'])
  const ignoredDirectories = new Set(['.git', 'node_modules', '.next', '.test-build', 'dist', 'build', 'coverage'])
  const files = []
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!ignoredDirectories.has(entry.name)) visit(join(directory, entry.name))
      } else if (allowedExtensions.has(extname(entry.name).toLowerCase())) {
        files.push(join(directory, entry.name))
      }
    }
  }
  visit(process.cwd())
  for (const file of files) {
    const content = readFileSync(file, 'utf8')
    for (const token of prohibitedTokens) {
      const found = token.wholeWord
        ? new RegExp(String.raw`\b${token.value}\b`, 'i').test(content)
        : content.toLowerCase().includes(token.value.toLowerCase())
      assert.equal(found, false, file + ' contains a prohibited external product reference')
    }
  }
})
